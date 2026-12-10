import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  bytea,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  type AnyPgColumn,
  pgEnum,
  type PgTableExtraConfigValue,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { Capability, DEFAULT_MONTHLY_TOKEN_CAP, type PricePatch, type RunContext } from "@open-macaron/contracts";
import type { Route } from "../routing/routes.ts";

/** Money is stored as integer micro-dollars: no floating point anywhere near a bill. */
const usdMicros = (name: string) => bigint(name, { mode: "number" });
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const threadKind = pgEnum("thread_kind", ["issue", "pull"]);
/** `refused`: answered with a refusal, which `retry` replays once its cause is fixed. */
export const eventStatus = pgEnum("event_status", ["pending", "done", "dropped", "refused"]);
export const runStatus = pgEnum("run_status", ["pending", "dispatched", "running", "completed", "failed", "aborted"]);
export const runMode = pgEnum("run_mode", ["triage", "plan", "implement", "address_review", "reproduce", "verify", "retro", "review", "full_review"]);
export const ledgerKind = pgEnum("ledger_kind", ["run", "router"]);
/** What a user may ask the bot for: one value per capability, appended by migrations, never renamed. */
export const capability = pgEnum("capability", Capability.enum);
export const userRole = pgEnum("user_role", ["user", "admin"]);
/** `expired` is written when a pending invitation past its date stands in the way of a new one. */
export const invitationStatus = pgEnum("invitation_status", ["pending", "accepted", "revoked", "expired"]);

/** Singleton row (id = 1): the notifications poller's state. Persisted so restarts never poll early. */
export const pollState = pgTable(
  "poll_state",
  {
    id: integer("id").primaryKey(),
    lastModified: text("last_modified"),
    intervalSec: integer("interval_sec").notNull(),
    notBefore: timestamp("not_before", { withTimezone: true }).notNull(),
    consecutiveErrors: integer("consecutive_errors").notNull().default(0),
  },
  (table) => [check("poll_state_singleton", sql`${table.id} = 1`)],
);

/**
 * Every published configuration the controller applied, newest last: the boot fallback when Pages
 * is unreachable, and a record of which commit of open-macaron/config was live when.
 */
export const configSnapshots = pgTable(
  "config_snapshots",
  {
    commit: text("commit").primaryKey(),
    files: jsonb("files").$type<Record<string, string>>().notNull(),
    appliedAt: timestamp("applied_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("config_snapshots_applied_at").on(table.appliedAt)],
);

/**
 * The bot's fork of each configured upstream, picked and created by the controller (ForkRegistry),
 * never named by the configuration. Keyed by GitHub's repository id, which survives renames and
 * transfers. GitHub allows one fork per fork network, so upstreams of one network share a fork.
 */
export const forks = pgTable(
  "forks",
  {
    upstreamId: bigint("upstream_id", { mode: "number" }).primaryKey(),
    /** Lower-cased `owner/name`, as the configuration keys repositories; follows renames. */
    upstreamKey: text("upstream_key").notNull(),
    forkId: bigint("fork_id", { mode: "number" }).notNull(),
    forkName: text("fork_name").notNull(),
    /** Set once Actions, wiki, issues and projects are off: before, nothing may use the fork. */
    readyAt: timestamp("ready_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [uniqueIndex("forks_upstream_key").on(table.upstreamKey)],
);

/** An upstream issue (and the PR the bot opened for it, if any). */
export const threads = pgTable(
  "threads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    repo: text("repo").notNull(),
    number: integer("number").notNull(),
    kind: threadKind("kind").notNull(),
    branch: text("branch"),
    prNumber: integer("pr_number"),
    loops: integer("loops").notNull().default(0),
    /** No longer written: each loop has its own status comment (effect `status`). Kept for history. */
    statusCommentId: bigint("status_comment_id", { mode: "number" }),
    /** No longer written: see statusCommentId. */
    prStatusCommentId: bigint("pr_status_comment_id", { mode: "number" }),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("threads_repo_number").on(table.repo, table.number),
    index("threads_repo_pr").on(table.repo, table.prNumber),
  ],
);

/** A trigger seen on a thread. Dedupes notifications; pg-boss schedules the thread's processing. */
export const events = pgTable(
  "events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    externalId: text("external_id").notNull(),
    /** What the notification was about: the issue, or a pull request (the bot's own or not). */
    subjectKind: threadKind("subject_kind").notNull(),
    subjectNumber: integer("subject_number").notNull(),
    author: text("author").notNull(),
    /** The author's immutable GitHub id: whose capabilities and key a run uses. Null before this column existed. */
    authorId: bigint("author_id", { mode: "number" }),
    kind: text("kind").notNull(),
    url: text("url").notNull(),
    body: text("body").notNull(),
    status: eventStatus("status").notNull().default("pending"),
    /** Why the request was refused, as its refusal comment said. Null before this column existed. */
    refusal: text("refusal"),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("events_thread_external").on(table.threadId, table.externalId),
    index("events_thread_status").on(table.threadId, table.status),
    // The admins' list of refusals, newest first: a refused request keeps its reason once `retry` replayed it.
    index("events_created").on(table.createdAt),
  ],
);

export const runs = pgTable(
  "runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ticket: text("ticket").notNull(),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "restrict" }),
    loop: integer("loop").notNull(),
    mode: runMode("mode").notNull(),
    status: runStatus("status").notNull().default("pending"),
    harness: text("harness").notNull(),
    model: text("model").notNull(),
    /** The harness's background model, fixed at launch like `model`: the run's key allows only these two. Null before this column existed. */
    fastModel: text("fast_model"),
    context: jsonb("context").$type<RunContext>().notNull(),
    /** What the run was routed to do: where it answers, what it checked out. Null before this column existed. */
    route: jsonb("route").$type<Route>(),
    keyHash: text("key_hash"),
    /** The run's LLM key, held only until the ticket is redeemed, then wiped. */
    keySecret: text("key_secret"),
    limitMicros: usdMicros("limit_micros").notNull(),
    costMicros: usdMicros("cost_micros"),
    /** The tokens its key counted, read at settlement; null before this was recorded, or when Bifrost couldn't be read. */
    tokensUsed: bigint("tokens_used", { mode: "number" }),
    /** The run's token ceiling, fixed at launch when its key could use a free model: reserved against its key's token cap until settled. */
    tokenLimit: bigint("token_limit", { mode: "number" }),
    /** GitHub id of the user who asked for the run (retries and escalations keep it). Null for runs before this column existed. */
    triggerGithubId: bigint("trigger_github_id", { mode: "number" }),
    /** The account the run is billed to, on its own LLM key. Null for runs before users' keys. */
    payerId: text("payer_id").references(() => users.id, { onDelete: "set null" }),
    /** The payer's key it is billed to, whose monthly caps it counts against. Null once that key is deleted, and for runs before users' keys. */
    llmKeyId: uuid("llm_key_id").references(() => llmKeys.id, { onDelete: "set null" }),
    ghRunId: bigint("gh_run_id", { mode: "number" }),
    redeemedAt: timestamp("redeemed_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    /** Set once the key's final usage is in the ledger (Bifrost reports usage some seconds late). */
    settledAt: timestamp("settled_at", { withTimezone: true }),
    failure: text("failure"),
    createdAt: createdAt(),
  },
  (table) => [
    uniqueIndex("runs_ticket").on(table.ticket),
    uniqueIndex("runs_gh_run").on(table.ghRunId),
    uniqueIndex("runs_thread_loop").on(table.threadId, table.loop),
    index("runs_status").on(table.status),
    index("runs_trigger_created").on(table.triggerGithubId, table.createdAt),
    index("runs_payer_created").on(table.payerId, table.createdAt),
    index("runs_llm_key_created").on(table.llmKeyId, table.createdAt),
  ],
);

/** Append-only record of money spent. */
export const ledger = pgTable(
  "ledger",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: ledgerKind("kind").notNull(),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "restrict" }),
    repo: text("repo").notNull(),
    /** The org file's login, for reports; rows from before orgs were moved to their repository owner's (migration org_ledger). */
    org: text("org").notNull(),
    usdMicros: usdMicros("usd_micros").notNull(),
    at: createdAt(),
  },
  (table) => [index("ledger_repo_at").on(table.repo, table.at), index("ledger_org_at").on(table.org, table.at)],
);

/** Idempotency keys for external side effects: a retried job never posts twice. */
export const effects = pgTable(
  "effects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    threadId: uuid("thread_id")
      .notNull()
      .references(() => threads.id, { onDelete: "cascade" }),
    loop: integer("loop").notNull(),
    kind: text("kind").notNull(),
    externalId: text("external_id"),
    createdAt: createdAt(),
  },
  (table) => [uniqueIndex("effects_thread_loop_kind").on(table.threadId, table.loop, table.kind)],
);

// Users and sessions: better-auth's tables (packages/controller/src/auth/auth.ts), hand-owned here.
// Field names are better-auth's; the adapter maps them to these columns.

const updatedAt = () =>
  timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date());

/** A person who signed in with GitHub. Only invited GitHub ids (or the operator's admins) can become one. */
export const users = pgTable("users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  /** Written when the GitHub account is linked, in the same request as the user's creation. */
  githubId: bigint("github_id", { mode: "number" }).unique(),
  githubLogin: text("github_login"),
  role: userRole("role").notNull().default("user"),
  /** Granted by an admin: at invitation, then on the Users page. Never set through better-auth. */
  capabilities: capability("capabilities").array().notNull().default(sql`'{}'::capability[]`),
  /**
   * Unused since caps moved to each key (llm_keys): kept while a controller of the previous release
   * may still read it during a rollout or a rollback, then dropped by a later migration (#259).
   */
  monthlyCapMicros: usdMicros("monthly_cap_micros"),
  /** Unused, as `monthlyCapMicros`. */
  monthlyTokenCap: bigint("monthly_token_cap", { mode: "number" }).default(DEFAULT_MONTHLY_TOKEN_CAP),
  /** The models the user picked for their runs, each one priced by the gateway; null for none. */
  /**
   * Unused since picks moved to each key (llm_keys.model_id…): copied there by the migration, kept
   * while a previous release may still read it, dropped by a later one.
   */
  modelPreferences: jsonb("model_preferences").$type<{ readonly model?: string; readonly fastModel?: string; readonly reviewModel?: string }>(),
  /** When the user closed the web app's onboarding; null until then, so it opens at their first visit. */
  onboardedAt: timestamp("onboarded_at", { withTimezone: true }),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const sessions = pgTable(
  "sessions",
  {
    id: text("id").primaryKey(),
    token: text("token").notNull().unique(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("sessions_user").on(table.userId)],
);

/** The GitHub account behind a user. Its OAuth tokens are never stored (auth.ts drops them). */
export const accounts = pgTable(
  "accounts",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", { withTimezone: true }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", { withTimezone: true }),
    scope: text("scope"),
    password: text("password"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("accounts_user").on(table.userId), uniqueIndex("accounts_provider_account").on(table.providerId, table.accountId)],
);

/** better-auth's short-lived values: the OAuth state of a sign-in in progress. */
export const verifications = pgTable(
  "verifications",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [index("verifications_identifier").on(table.identifier)],
);

/** Who may create an account: a GitHub id, resolved from the login when invited, and what they may ask for. */
export const invitations = pgTable(
  "invitations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    githubId: bigint("github_id", { mode: "number" }).notNull(),
    githubLogin: text("github_login").notNull(),
    capabilities: capability("capabilities").array().notNull(),
    invitedBy: text("invited_by")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    status: invitationStatus("status").notNull().default("pending"),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    // At most one pending invitation per GitHub account.
    uniqueIndex("invitations_pending_github").on(table.githubId).where(sql`${table.status} = 'pending'`),
    index("invitations_created").on(table.createdAt),
  ],
);

/** Append-only record of what admins changed: invitations, capabilities. */
export const adminAudit = pgTable(
  "admin_audit",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actorId: text("actor_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    action: text("action").notNull(),
    target: text("target").notNull(),
    details: jsonb("details").$type<Record<string, unknown>>().notNull().default({}),
    at: createdAt(),
  },
  (table) => [index("admin_audit_at").on(table.at)],
);

/**
 * The database dumps the backup job took (deploy/openshift/backup.yaml), recorded once each dump
 * file is complete. A controller with migrations to apply refuses to start without a recent one
 * (MIGRATION_BACKUP_MAX_AGE_MINUTES), so no release migrates production without a backup.
 */
export const databaseBackups = pgTable(
  "database_backups",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    database: text("database").notNull(),
    file: text("file").notNull(),
    bytes: bigint("bytes", { mode: "number" }).notNull(),
    finishedAt: timestamp("finished_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("database_backups_database_finished").on(table.database, table.finishedAt)],
);

/**
 * LLM endpoints an administrator approved: users' keys are only ever sent there. The base URL is
 * unique and never updated (no route changes it): disabling one and approving another is the only
 * way to move, so a saved key can't be redirected to a new host.
 */
/** How macaron talks to an endpoint (packages/providers). Both values exist from the start: a version without a provider refuses its endpoints. */
export const endpointProvider = pgEnum("endpoint_provider", ["generic", "openrouter"]);

export const llmEndpoints = pgTable(
  "llm_endpoints",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    /** Never changes, like the base URL. */
    provider: endpointProvider("provider").notNull().default("generic"),
    /** One endpoint per base URL and provider: a generic endpoint at a provider's own URL doesn't stop that provider's. */
    baseUrl: text("base_url").notNull(),
    enabled: boolean("enabled").notNull().default(true),
    pricingNote: text("pricing_note"),
    /** The models runs use when a key picks none; one of the endpoint's own (composite keys). */
    defaultModelId: uuid("default_model_id"),
    defaultFastModelId: uuid("default_fast_model_id"),
    /** Null for the deployment's defaults (LLM_ENDPOINT_DEFAULTS). */
    createdBy: text("created_by").references(() => users.id, { onDelete: "restrict" }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table): PgTableExtraConfigValue[] => [
    uniqueIndex("llm_endpoints_provider_base_url").on(table.provider, table.baseUrl),
    foreignKey({ name: "llm_endpoints_default_model_fkey", columns: [table.id, table.defaultModelId], foreignColumns: [llmEndpointModels.endpointId, llmEndpointModels.id] }).onDelete("restrict"),
    foreignKey({ name: "llm_endpoints_default_fast_model_fkey", columns: [table.id, table.defaultFastModelId], foreignColumns: [llmEndpointModels.endpointId, llmEndpointModels.id] }).onDelete("restrict"),
  ],
);

/** Where a price came from: the seed of the catalogs' migration, an administrator's upload, or a provider's feed. */
export const llmPriceSource = pgEnum("llm_price_source", ["seed", "upload", "feed"]);

/**
 * The models of each endpoint's catalog. Never deleted: a model an upload or a feed drops loses its
 * price (runs refuse it), and an administrator stops offering it.
 */
export const llmEndpointModels = pgTable(
  "llm_endpoint_models",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    endpointId: uuid("endpoint_id")
      .notNull()
      .references((): AnyPgColumn => llmEndpoints.id, { onDelete: "restrict" }),
    /** What runs send, and Bifrost lists and prices. */
    name: text("name").notNull(),
    /** What the endpoint calls it: the name, unless the gateway aliases one to the other. */
    upstreamId: text("upstream_id").notNull(),
    label: text("label"),
    readsImages: boolean("reads_images").notNull(),
    /** An administrator offers it to the endpoint's users. */
    offered: boolean("offered").notNull().default(false),
    /** Its current price, one of its own (composite key); null when its source gives none usable. */
    priceId: uuid("price_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table): PgTableExtraConfigValue[] => [
    uniqueIndex("llm_endpoint_models_endpoint_name").on(table.endpointId, table.name),
    uniqueIndex("llm_endpoint_models_endpoint_id").on(table.endpointId, table.id),
    foreignKey({ name: "llm_endpoint_models_price_fkey", columns: [table.id, table.priceId], foreignColumns: [llmModelPrices.modelId, llmModelPrices.id] }).onDelete("restrict"),
  ],
);

/**
 * Append-only: every price each model had. A feed can never make a model free: only an
 * administrator's upload, or the seed, says a model costs nothing (and caps its runs by tokens).
 */
export const llmModelPrices = pgTable(
  "llm_model_prices",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    modelId: uuid("model_id")
      .notNull()
      .references((): AnyPgColumn => llmEndpointModels.id, { onDelete: "restrict" }),
    source: llmPriceSource("source").notNull(),
    /** The administrator who uploaded it; null for the seed and feeds. */
    setBy: text("set_by").references(() => users.id, { onDelete: "restrict" }),
    free: boolean("free").notNull(),
    /** A free model's ceiling on one run's tokens. */
    maxRunTokens: bigint("max_run_tokens", { mode: "number" }),
    /** A paid model's prices, by Bifrost's price-patch fields, in USD. */
    patch: jsonb("patch").$type<PricePatch>(),
    at: createdAt(),
  },
  (table): PgTableExtraConfigValue[] => [
    uniqueIndex("llm_model_prices_model_id").on(table.modelId, table.id),
    index("llm_model_prices_model_at").on(table.modelId, table.at),
    // IS NOT NULL first: a check that evaluates to NULL passes.
    check(
      "llm_model_prices_free_or_priced",
      sql`(${table.free} AND ${table.maxRunTokens} IS NOT NULL AND ${table.maxRunTokens} > 0 AND ${table.patch} IS NULL) OR (NOT ${table.free} AND ${table.patch} IS NOT NULL AND ${table.maxRunTokens} IS NULL)`,
    ),
    check("llm_model_prices_feed_never_free", sql`NOT ${table.free} OR ${table.source} <> 'feed'`),
  ],
);

export const runModelRole = pgEnum("run_model_role", ["model", "fast", "review"]);

/** What each role of a run was minted with: settlement and reports read this, never live prices. */
export const runModels = pgTable(
  "run_models",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id, { onDelete: "restrict" }),
    role: runModelRole("role").notNull(),
    modelId: uuid("model_id").notNull(),
    priceId: uuid("price_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.runId, table.role] }),
    index("run_models_model").on(table.modelId),
    foreignKey({ name: "run_models_price_fkey", columns: [table.modelId, table.priceId], foreignColumns: [llmModelPrices.modelId, llmModelPrices.id] }).onDelete("restrict"),
  ],
);

export const llmKeyStatus = pgEnum("llm_key_status", ["valid", "rejected"]);
/** What happened to a user's key; the user sees these on their key page. */
export const llmKeyEventKind = pgEnum("llm_key_event_kind", ["created", "replaced", "deleted", "used", "rejected", "unreachable"]);

/**
 * Users' LLM keys, sealed with AES-256-GCM under a key-encryption key that never reaches the
 * database (LLM_KEK_DIR, src/keys/key-ring.ts). The additional data binds a ciphertext to its user
 * and endpoint: a row copied to another user or endpoint doesn't open. A user's default key pays
 * for every repository their targets (llm_key_targets) don't name.
 */
export const llmKeys = pgTable(
  "llm_keys",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    isDefault: boolean("is_default").notNull().default(false),
    endpointId: uuid("endpoint_id")
      .notNull()
      .references(() => llmEndpoints.id, { onDelete: "restrict" }),
    kekVersion: integer("kek_version").notNull(),
    iv: bytea("iv").notNull(),
    ciphertext: bytea("ciphertext").notNull(),
    tag: bytea("tag").notNull(),
    /** The key's last 4 characters, so its owner can tell which key it is. */
    last4: text("last4").notNull(),
    status: llmKeyStatus("status").notNull().default("valid"),
    /** When the endpoint last accepted it. */
    validatedAt: timestamp("validated_at", { withTimezone: true }).notNull(),
    /** The models its runs use, among its endpoint's (composite keys); null for the endpoint's default. */
    modelId: uuid("model_id"),
    fastModelId: uuid("fast_model_id"),
    /**
     * Unused since picks moved per mode (llm_key_mode_models, its `review` row): copied there by
     * the migration, kept so the previous release keeps serving during a rollout.
     */
    reviewModelId: uuid("review_model_id"),
    /** What the runs billed to it may cost each calendar month (UTC); null for no cap. */
    monthlyCapMicros: usdMicros("monthly_cap_micros"),
    /** The tokens its runs on free models may use each month; null for no cap. */
    monthlyTokenCap: bigint("monthly_token_cap", { mode: "number" }).default(DEFAULT_MONTHLY_TOKEN_CAP),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table): PgTableExtraConfigValue[] => [
    uniqueIndex("llm_keys_user_name").on(table.userId, table.name),
    uniqueIndex("llm_keys_user_default").on(table.userId).where(sql`${table.isDefault}`),
    // What llm_key_mode_models refers to, so that a mode's pick stays on its key's endpoint.
    uniqueIndex("llm_keys_id_endpoint").on(table.id, table.endpointId),
    // A key picks among its own endpoint's models only.
    foreignKey({ name: "llm_keys_model_fkey", columns: [table.endpointId, table.modelId], foreignColumns: [llmEndpointModels.endpointId, llmEndpointModels.id] }).onDelete("restrict"),
    foreignKey({ name: "llm_keys_fast_model_fkey", columns: [table.endpointId, table.fastModelId], foreignColumns: [llmEndpointModels.endpointId, llmEndpointModels.id] }).onDelete("restrict"),
    foreignKey({ name: "llm_keys_review_model_fkey", columns: [table.endpointId, table.reviewModelId], foreignColumns: [llmEndpointModels.endpointId, llmEndpointModels.id] }).onDelete("restrict"),
  ],
);

/**
 * The model a key's runs of one mode use instead of the key's model (llm_keys.model_id). Its
 * `review` row also checks a full review's rules. Kept on the key's endpoint by composite keys.
 */
export const llmKeyModeModels = pgTable(
  "llm_key_mode_models",
  {
    keyId: uuid("key_id").notNull(),
    endpointId: uuid("endpoint_id").notNull(),
    mode: runMode("mode").notNull(),
    modelId: uuid("model_id").notNull(),
  },
  (table): PgTableExtraConfigValue[] => [
    primaryKey({ columns: [table.keyId, table.mode] }),
    foreignKey({ name: "llm_key_mode_models_key_fkey", columns: [table.keyId, table.endpointId], foreignColumns: [llmKeys.id, llmKeys.endpointId] }).onDelete("cascade"),
    foreignKey({ name: "llm_key_mode_models_model_fkey", columns: [table.endpointId, table.modelId], foreignColumns: [llmEndpointModels.endpointId, llmEndpointModels.id] }).onDelete("restrict"),
  ],
);

/**
 * The organisations (`owner`) and repositories (`owner/name`, lowercase) a user's runs bill to
 * another key than their default: a repository wins over its organisation. Deleting a key drops
 * its targets, which fall back to the default.
 */
export const llmKeyTargets = pgTable(
  "llm_key_targets",
  {
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    target: text("target").notNull(),
    keyId: uuid("key_id")
      .notNull()
      .references(() => llmKeys.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.target] }), index("llm_key_targets_key").on(table.keyId)],
);

/** Append-only (a trigger refuses updates): the history of each user's key, never the key itself. */
export const llmKeyEvents = pgTable(
  "llm_key_events",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    kind: llmKeyEventKind("kind").notNull(),
    endpointId: uuid("endpoint_id").references(() => llmEndpoints.id, { onDelete: "restrict" }),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "restrict" }),
    /** No foreign key: the history outlives its keys, and an append-only row can't be set to null. */
    keyId: uuid("key_id"),
    /** The key's name then. */
    keyName: text("key_name"),
    last4: text("last4"),
    detail: text("detail"),
    at: createdAt(),
  },
  (table) => [index("llm_key_events_user_at").on(table.userId, table.at)],
);
