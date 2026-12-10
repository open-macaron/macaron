import { z } from "zod";
import { Capability } from "./capability.ts";
import { EndpointModel, PricingDocument, ProviderId } from "./catalog.ts";
import { GitHubLogin, RepoSlug } from "./ids.ts";
import { Mode } from "./mode.ts";

// The web app's API on the controller (/v1/me, /v1/admin). Dates travel as ISO strings.

const Timestamp = z.iso.datetime({ offset: true });

/** At least one capability, each once. */
export const Capabilities = z
  .array(Capability)
  .min(1, "grant at least one capability")
  .refine((capabilities) => new Set(capabilities).size === capabilities.length, "a capability appears twice");

export const Me = z.object({
  githubId: z.int().positive(),
  githubLogin: GitHubLogin,
  name: z.string(),
  avatarUrl: z.url().nullable(),
  role: z.enum(["user", "admin"]),
  capabilities: z.array(Capability),
  /** When they closed the web app's onboarding; null until then. */
  onboardedAt: Timestamp.nullable(),
});
export type Me = z.infer<typeof Me>;

/** What the runs billed to one key may cost each calendar month (UTC); null for no cap. */
export const MonthlyCapUsd = z.number().positive("a cap is above $0").max(100_000).multipleOf(0.01, "whole cents").nullable();

/**
 * What the runs on free models billed to one key may use each calendar month (UTC), in tokens; null
 * for no cap. Free models cost $0, so the dollar cap can't bound them.
 */
export const MonthlyTokenCap = z.int().positive("a cap is above 0 tokens").max(100_000_000_000).nullable();

/** Every key's token cap until its owner changes it. */
export const DEFAULT_MONTHLY_TOKEN_CAP = 500_000_000;

/** A key's monthly caps, and what it was billed and used this month (UTC). */
export const KeyMonth = z.object({
  monthlyCapUsd: MonthlyCapUsd,
  /** Settled runs billed to this key. */
  spentUsd: z.number().nonnegative(),
  /** The limits of its runs not settled yet, counted against the cap until they are. */
  reservedUsd: z.number().nonnegative(),
  monthlyTokenCap: MonthlyTokenCap,
  /** Tokens of its settled runs on free models. */
  tokensUsed: z.int().nonnegative(),
  /** The token ceilings of its runs on free models not settled yet, counted against the token cap until they are. */
  tokensReserved: z.int().nonnegative(),
});
export type KeyMonth = z.infer<typeof KeyMonth>;

export const InvitationStatus = z.enum(["pending", "accepted", "revoked", "expired"]);
export type InvitationStatus = z.infer<typeof InvitationStatus>;

export const Invitation = z.object({
  id: z.uuid(),
  githubId: z.int().positive(),
  githubLogin: GitHubLogin,
  capabilities: z.array(Capability),
  invitedBy: GitHubLogin,
  createdAt: Timestamp,
  expiresAt: Timestamp,
  status: InvitationStatus,
});
export type Invitation = z.infer<typeof Invitation>;

export const Invitations = z.object({ invitations: z.array(Invitation) });
export type Invitations = z.infer<typeof Invitations>;

export const CreateInvitation = z.object({ githubLogin: GitHubLogin, capabilities: Capabilities });
export type CreateInvitation = z.infer<typeof CreateInvitation>;

export const UserAccount = z.object({
  id: z.string().min(1),
  githubId: z.int().positive(),
  githubLogin: GitHubLogin,
  name: z.string(),
  avatarUrl: z.url().nullable(),
  role: z.enum(["user", "admin"]),
  capabilities: z.array(Capability),
  createdAt: Timestamp,
  lastSignInAt: Timestamp.nullable(),
});
export type UserAccount = z.infer<typeof UserAccount>;

export const UserAccounts = z.object({ users: z.array(UserAccount) });
export type UserAccounts = z.infer<typeof UserAccounts>;

export const SetCapabilities = z.object({ capabilities: Capabilities });
export type SetCapabilities = z.infer<typeof SetCapabilities>;

/** A refusal the web app shows on a form field: `{ error, field }`. */
export const FieldError = z.object({ error: z.string(), field: z.string(), message: z.string() });
export type FieldError = z.infer<typeof FieldError>;

export const UsageRun = z.object({
  id: z.uuid(),
  repo: z.string(),
  number: z.int().positive(),
  kind: z.enum(["issue", "pull"]),
  mode: z.string(),
  status: z.enum(["pending", "dispatched", "running", "completed", "failed", "aborted"]),
  model: z.string(),
  /** Settled cost; null until the backend reported the run's final usage. */
  costUsd: z.number().nonnegative().nullable(),
  /** Tokens its key counted, read at settlement; null until then, or when they couldn't be read. */
  tokensUsed: z.int().nonnegative().nullable(),
  createdAt: Timestamp,
});
export type UsageRun = z.infer<typeof UsageRun>;

export const UsagePage = z.object({
  runs: z.array(UsageRun),
  /** Pass as `before` for the next page; null on the last one. */
  nextCursor: z.string().nullable(),
  /** This calendar month (UTC), settled runs only. */
  monthUsd: z.number().nonnegative(),
  monthRuns: z.int().nonnegative(),
});
export type UsagePage = z.infer<typeof UsagePage>;

export const UsageQuery = z.object({
  before: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type UsageQuery = z.infer<typeof UsageQuery>;

const RunStatus = UsageRun.shape.status;

/** Who asked for a run: their account when they have one, else the login of the comment that triggered it. */
export const RunAsker = z.object({
  githubId: z.int().positive().nullable(),
  login: z.string(),
  name: z.string().nullable(),
  avatarUrl: z.string().nullable(),
  /** False when no account has this GitHub id (a review bot, a deleted account). */
  hasAccount: z.boolean(),
});
export type RunAsker = z.infer<typeof RunAsker>;

export const AdminRun = UsageRun.extend({
  asker: RunAsker,
  /** The comment, review or issue that asked for the run. */
  triggerUrl: z.string(),
  instruction: z.string(),
  /** The workflow run in the runner repository; null until it was dispatched. */
  runUrl: z.string().nullable(),
  prNumber: z.int().positive().nullable(),
  limitUsd: z.number().nonnegative(),
  /** Why the run failed or was aborted, as the controller recorded it. */
  failure: z.string().nullable(),
  finishedAt: Timestamp.nullable(),
});
export type AdminRun = z.infer<typeof AdminRun>;

const ActivityFilters = z.object({
  /** The asker's GitHub id. */
  user: z.coerce.number().int().positive().optional(),
  repo: z
    .string()
    .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/)
    .optional(),
});

export const AdminRunsQuery = UsageQuery.extend(ActivityFilters.shape).extend({
  status: RunStatus.optional(),
  mode: Mode.optional(),
});
export type AdminRunsQuery = z.infer<typeof AdminRunsQuery>;

export const AdminRunsPage = z.object({
  runs: z.array(AdminRun),
  nextCursor: z.string().nullable(),
  /** This calendar month (UTC) under the same filters: settled cost, runs started, runs failed. */
  monthUsd: z.number().nonnegative(),
  monthRuns: z.int().nonnegative(),
  monthFailed: z.int().nonnegative(),
});
export type AdminRunsPage = z.infer<typeof AdminRunsPage>;

/** How far back the models page looks: today and the days before it (UTC). */
export const ModelStatsRange = z.enum(["7d", "30d", "90d"]);
export type ModelStatsRange = z.infer<typeof ModelStatsRange>;

export const AdminModelStatsQuery = z.object({ range: ModelStatsRange.default("30d") });
export type AdminModelStatsQuery = z.infer<typeof AdminModelStatsQuery>;

/** What each model's settled runs cost and used over a range, most runs first. */
export const AdminModelStats = z.object({
  since: Timestamp,
  models: z.array(
    z.object({
      model: z.string(),
      runs: z.int().positive(),
      avgCostUsd: z.number().nonnegative(),
      /** Over the runs whose tokens could be read; null when none could. */
      avgTokens: z.number().nonnegative().nullable(),
      totalCostUsd: z.number().nonnegative(),
      totalTokens: z.int().nonnegative(),
    }),
  ),
});
export type AdminModelStats = z.infer<typeof AdminModelStats>;

/** A request the bot refused to run (no key, a budget, a missing capability…). */
export const AdminRefusal = z.object({
  id: z.uuid(),
  repo: z.string(),
  number: z.int().positive(),
  kind: z.enum(["issue", "pull"]),
  author: z.string(),
  authorId: z.int().positive().nullable(),
  /** The comment that asked. */
  url: z.string(),
  /** Null for refusals recorded before reasons were kept. */
  reason: z.string().nullable(),
  createdAt: Timestamp,
});
export type AdminRefusal = z.infer<typeof AdminRefusal>;

export const AdminRefusalsQuery = UsageQuery.extend(ActivityFilters.shape);
export type AdminRefusalsQuery = z.infer<typeof AdminRefusalsQuery>;

export const AdminRefusalsPage = z.object({
  refusals: z.array(AdminRefusal),
  nextCursor: z.string().nullable(),
});
export type AdminRefusalsPage = z.infer<typeof AdminRefusalsPage>;

/**
 * An LLM endpoint an administrator approved: users' keys are only ever sent there. Its base URL
 * never changes (disable it and approve another): saved keys can't be redirected to a new host.
 */
export const Endpoint = z.object({
  id: z.uuid(),
  name: z.string(),
  /** How macaron talks to it: its key check, and where its models and prices come from. Never changes. */
  provider: ProviderId,
  baseUrl: z.url(),
  enabled: z.boolean(),
  pricingNote: z.string().nullable(),
  /** Null for the deployment's defaults (LLM_ENDPOINT_DEFAULTS). */
  createdBy: GitHubLogin.nullable(),
  createdAt: Timestamp,
});
export type Endpoint = z.infer<typeof Endpoint>;

export const Endpoints = z.object({ endpoints: z.array(Endpoint) });
export type Endpoints = z.infer<typeof Endpoints>;

/** https only, no credentials, query or fragment; a trailing slash is dropped. The controller also checks the host resolves to public addresses. */
export const EndpointBaseUrl = z
  .url({ protocol: /^https$/, error: "an https:// URL" })
  // Runs even when the URL check failed: parse without throwing, that issue is already reported.
  .refine((value) => {
    const url = URL.parse(value);
    return url === null || (url.username === "" && url.password === "" && url.search === "" && url.hash === "");
  }, "no credentials, query or fragment in the URL")
  .transform((value) => value.replace(/\/+$/, ""));

const EndpointName = z.string().trim().min(2).max(60);
const PricingNote = z
  .string()
  .trim()
  .max(280)
  .nullish()
  .transform((note) => (note === undefined || note === null || note === "" ? null : note));

/**
 * An endpoint the deployment approves at start (LLM_ENDPOINT_DEFAULTS): a generic one, whose
 * models and prices an administrator uploads afterwards.
 */
export const EndpointDefault = z.object({ name: EndpointName, baseUrl: EndpointBaseUrl, pricingNote: PricingNote });
export type EndpointDefault = z.infer<typeof EndpointDefault>;

/**
 * An endpoint to approve: a generic one (any Anthropic-compatible API, with the models and prices
 * an administrator uploads), or OpenRouter (its own base URL, models and prices from its catalog).
 */
export const CreateEndpoint = z.discriminatedUnion("provider", [
  EndpointDefault.extend({ provider: z.literal("generic"), pricing: PricingDocument }),
  z.object({ provider: z.literal("openrouter"), name: EndpointName, pricingNote: PricingNote }),
]);
export type CreateEndpoint = z.infer<typeof CreateEndpoint>;

export const SetEndpointEnabled = z.object({ enabled: z.boolean() });
export type SetEndpointEnabled = z.infer<typeof SetEndpointEnabled>;

/** An endpoint as users pick it for their key. */
/** A model an endpoint offers, as its users pick it for a key. */
export const OfferedModel = EndpointModel.pick({ id: true, name: true, label: true, readsImages: true, isDefault: true, isDefaultFast: true }).extend({
  /** Served at no charge: a run on it is capped by tokens, not dollars. */
  free: z.boolean(),
});
export type OfferedModel = z.infer<typeof OfferedModel>;

export const EndpointChoice = Endpoint.pick({ id: true, name: true, provider: true, baseUrl: true, pricingNote: true }).extend({
  /** What its users may pick; its defaults among them. */
  models: z.array(OfferedModel),
});
export type EndpointChoice = z.infer<typeof EndpointChoice>;

export const LlmKeyStatus = z.enum(["valid", "rejected"]);

/**
 * How its owner tells a key from their others: "Work", "Personal". Letters, digits, spaces and
 * `._-` only: refusals quote it on GitHub, where `@`, markdown or a link would do more than name it.
 */
export const LlmKeyName = z
  .string()
  .trim()
  .min(1, "name the key")
  .max(40, "40 characters at most")
  .regex(/^[\p{L}\p{N}][\p{L}\p{N} ._-]*$/u, "letters, digits, spaces, dots, dashes and underscores only");

/**
 * Where a key pays instead of the default one: an organisation (`podman-desktop`, every repository
 * of it) or a repository (`podman-desktop/extension-bootc`), which wins over its organisation.
 * Lowercase: GitHub's names aren't case-sensitive.
 */
export const KeyTarget = z
  .string()
  .trim()
  .regex(/^(?!-)[A-Za-z0-9-]{1,39}(?<!-)(\/[A-Za-z0-9._-]{1,100})?$/, "an organisation (owner) or a repository (owner/name)")
  .transform((target) => target.toLowerCase());
export type KeyTarget = z.infer<typeof KeyTarget>;

/**
 * The models a key's runs use, among its endpoint's offered ones; null for the endpoint's default.
 * `modes` overrides the model for the modes it names, the others run on `modelId`. Rules are
 * checked on the `review` pick: a review runs on it, a full review's rule sessions too.
 */
export const KeyModelPicks = z.object({ modelId: z.uuid().nullable(), fastModelId: z.uuid().nullable(), modes: z.partialRecord(Mode, z.uuid()) });
export type KeyModelPicks = z.infer<typeof KeyModelPicks>;

/** One of a user's saved keys, as its owner sees it: never the key itself, only its last 4 characters. */
export const LlmKey = z.object({
  id: z.uuid(),
  name: z.string(),
  /** Pays for runs on repositories no target names. */
  isDefault: z.boolean(),
  endpoint: Endpoint.pick({ id: true, name: true, baseUrl: true, pricingNote: true, enabled: true }),
  last4: z.string(),
  /** `rejected` once the endpoint refused it during a run: save it again, or another. */
  status: LlmKeyStatus,
  /** The organisations and repositories it pays for instead of the default key, sorted. */
  targets: z.array(z.string()),
  month: KeyMonth,
  /** The models its runs use, among its endpoint's; null for the endpoint's default. */
  picks: KeyModelPicks,
  validatedAt: Timestamp,
  createdAt: Timestamp,
  updatedAt: Timestamp,
});
export type LlmKey = z.infer<typeof LlmKey>;

/** At most this many keys per user. */
export const MAX_LLM_KEYS = 10;

export const MyLlmKeys = z.object({
  /** The default first, then by name. */
  keys: z.array(LlmKey),
  /** The enabled endpoints a key may be saved for. */
  endpoints: z.array(EndpointChoice),
  /** False when this deployment can't store keys (no key-encryption key): saving is refused. */
  storage: z.boolean(),
  /** How many keys a user may save (MAX_LLM_KEYS). */
  maxKeys: z.int().positive(),
  /** Until when this session may save or delete a key; sign in again after. */
  freshUntil: Timestamp,
});
export type MyLlmKeys = z.infer<typeof MyLlmKeys>;

/** Printable ASCII without spaces: what every LLM API key looks like, and nothing a header could split on. */
const LlmKeyValue = z
  .string()
  .trim()
  .min(8, "too short for an API key")
  .max(1024, "too long for an API key")
  .regex(/^[\x21-\x7e]+$/, "printable characters only, without spaces");

/** A new key; the user's first becomes their default. */
export const AddLlmKey = z.object({ name: LlmKeyName, endpointId: z.uuid(), key: LlmKeyValue });
export type AddLlmKey = z.infer<typeof AddLlmKey>;

/** A new secret for a saved key: its name, targets and caps stay. */
export const ReplaceLlmKey = z.object({ key: LlmKeyValue });
export type ReplaceLlmKey = z.infer<typeof ReplaceLlmKey>;

/** A key's settings; each field left out is unchanged. A default is replaced by making another key the default. */
export const UpdateLlmKey = z.object({
  name: LlmKeyName.optional(),
  isDefault: z.literal(true).optional(),
  monthlyCapUsd: MonthlyCapUsd.optional(),
  monthlyTokenCap: MonthlyTokenCap.optional(),
  picks: KeyModelPicks.optional(),
});
export type UpdateLlmKey = z.infer<typeof UpdateLlmKey>;

export const SavedLlmKey = z.object({
  key: LlmKey,
  /** Models the endpoint offers that it didn't list for this key: runs needing them would fail. */
  missingModels: z.array(z.string()),
});
export type SavedLlmKey = z.infer<typeof SavedLlmKey>;

/** Runs on `target` are billed to the key `keyId`, replacing whichever key it named before. */
export const SetKeyTarget = z.object({ target: KeyTarget, keyId: z.uuid() });
export type SetKeyTarget = z.infer<typeof SetKeyTarget>;

export const KeyTargetQuery = z.object({ target: KeyTarget });
export type KeyTargetQuery = z.infer<typeof KeyTargetQuery>;

export const LlmKeyEventKind = z.enum(["created", "replaced", "deleted", "used", "rejected", "unreachable"]);

export const LlmKeyEvent = z.object({
  id: z.uuid(),
  kind: LlmKeyEventKind,
  at: Timestamp,
  /** The key's name then; null for events from before users had several keys. */
  keyName: z.string().nullable(),
  endpointName: z.string().nullable(),
  last4: z.string().nullable(),
  /** The thread of the run that used the key, for `used` and `rejected` during a run. */
  thread: z.object({ repo: z.string(), number: z.int().positive(), kind: z.enum(["issue", "pull"]) }).nullable(),
  detail: z.string().nullable(),
});
export type LlmKeyEvent = z.infer<typeof LlmKeyEvent>;

export const LlmKeyEvents = z.object({ events: z.array(LlmKeyEvent), nextCursor: z.string().nullable() });
export type LlmKeyEvents = z.infer<typeof LlmKeyEvents>;

export const LlmKeyEventsQuery = UsageQuery;
export type LlmKeyEventsQuery = z.infer<typeof LlmKeyEventsQuery>;

/** A repository the bot works on (or an org without any), as every signed-in user may see it: never its settings. */
export const OrgRow = z.object({
  org: z.string(),
  /** Null for an org that lists no repository and has no fallback repository onboarded yet. */
  repo: RepoSlug.nullable(),
  /** The bot's fork once it is ready; null means the bot can't work on `repo` yet. */
  fork: RepoSlug.nullable(),
  /** Configured by the org's fallback: onboarded on its first request, not listed. */
  fallback: z.boolean(),
});
export type OrgRow = z.infer<typeof OrgRow>;

export const OrgsPage = z.object({ rows: z.array(OrgRow), nextCursor: z.string().nullable() });
export type OrgsPage = z.infer<typeof OrgsPage>;

export const OrgsQuery = z.object({
  after: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(25),
});
export type OrgsQuery = z.infer<typeof OrgsQuery>;
