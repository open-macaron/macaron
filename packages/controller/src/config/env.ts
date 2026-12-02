import { z } from "zod";
import { CreateEndpoint, RepoSlug } from "@open-macaron/contracts";

const Secret = z.string().min(20, "looks too short to be a real credential");

/** Every environment variable the controller reads, as given. */
const RawEnv = z.object({
  NODE_ENV: z.enum(["production", "development", "test"]).default("production"),
  LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  PORT: z.coerce.number().int().min(1).max(65_535).default(8080),
  /** Public base URL (the Route to the edge); also the OIDC audience runners must request. */
  PUBLIC_URL: z.url({ protocol: /^https$/ }),
  DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, "expected a postgres:// URL"),
  /**
   * Set in production: a release with migrations to apply starts only if the database was dumped
   * within this many minutes (the backup job records each dump). Unset, migrations run as they come.
   */
  MIGRATION_BACKUP_MAX_AGE_MINUTES: z.coerce.number().int().positive().max(7 * 24 * 60).optional(),
  /** Directory holding global.yaml and orgs/: local runs and tests, used when CONFIG_URL is unset. */
  CONFIG_DIR: z.string().min(1).default("/opt/macaron/config"),
  /** open-macaron/config's snapshot on GitHub Pages (its `config.json` directory), e.g. https://open-macaron.github.io/config/v1. */
  CONFIG_URL: z.url({ protocol: /^https$/ }).optional(),
  /** open-macaron/config's immutable id: only its Pages deployments trigger a reload. */
  CONFIG_REPO_ID: z.coerce.number().int().positive().optional(),
  /** Kill switch: when false, notifications aren't polled and no run is launched; runs already going finish. */
  MACARON_ENABLED: z.stringbool().default(true),

  GITHUB_BOT_LOGIN: z.string().min(1).default("macaron-bot"),
  GITHUB_API_VERSION: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).default("2026-03-10"),
  GH_INTERACT: Secret,
  GH_PUSH: Secret,
  GH_ORG: Secret,

  RUNNER_REPO: RepoSlug.default(RepoSlug.parse("open-macaron/runner")),
  /** Immutable ids pinned in the OIDC check (DESIGN.md "Everything is public"). */
  RUNNER_REPO_ID: z.coerce.number().int().positive(),
  RUNNER_OWNER_ID: z.coerce.number().int().positive(),
  RUNNER_WORKFLOW: z.string().regex(/^[a-z0-9-]+\.ya?ml$/).default("run.yml"),
  /** Where `remember:` proposals go, as pull requests from the bot's fork of it. */
  KNOWLEDGE_REPO: RepoSlug.default(RepoSlug.parse("open-macaron/knowledge")),
  /** open-macaron/knowledge's read API on GitHub Pages (DESIGN.md §6.5). */
  KNOWLEDGE_URL: z.url({ protocol: /^https$/ }).default("https://open-macaron.github.io/knowledge/v1"),

  /** Bifrost: every run's key is a virtual key over the key of whoever the run is billed to. Its admin API, internal network only. */
  BIFROST_ADMIN_URL: z.url(),
  /** What runners use as ANTHROPIC_BASE_URL: the edge's inference-only route to Bifrost. */
  BIFROST_PUBLIC_URL: z.url({ protocol: /^https$/ }),
  BIFROST_ADMIN_USERNAME: z.string().min(1).default("macaron"),
  BIFROST_ADMIN_PASSWORD: Secret,
  /** The pinned list prices (deploy/bifrost/pricing.json, mounted from Bifrost's ConfigMap): each endpoint's provider is priced from it. */
  LLM_PRICING_FILE: z.string().startsWith("/", "an absolute path"),
  /**
   * Requests per minute a run's key may start. Bifrost checks a budget before a request and charges
   * it after, so this bounds how many requests can be in flight past the limit.
   */
  BIFROST_REQUESTS_PER_MINUTE: z.coerce.number().int().min(1).max(1_000).default(60),

  WEBHOOK_HMAC: z.string().min(32, "use at least 32 random characters"),

  /** Sign-in (the web app's users): configured when BETTER_AUTH_SECRET is set. Signs session cookies. */
  BETTER_AUTH_SECRET: z.string().min(32, "use at least 32 random characters").optional(),
  /** The org GitHub App users sign in with: Email addresses read-only, no repository access. */
  GITHUB_LOGIN_CLIENT_ID: z.string().min(1).optional(),
  GITHUB_LOGIN_CLIENT_SECRET: Secret.optional(),
  /**
   * LLM endpoints approved at every start, as JSON: [{"name", "baseUrl", "pricingNote"?}]. Inserted
   * when their base URL is missing, never updated: administrators manage them from the web app.
   */
  LLM_ENDPOINT_DEFAULTS: z
    .string()
    .transform((json, ctx) => {
      try {
        const parsed: unknown = JSON.parse(json);
        return parsed;
      } catch {
        ctx.addIssue({ code: "custom", message: "expected JSON" });
        return z.NEVER;
      }
    })
    .pipe(z.array(CreateEndpoint))
    .default([]),
  /**
   * The directory of the key-encryption keys users' LLM keys are sealed under (the Secret
   * `macaron-llm-kek`, mounted as files v1, v2…). Without it, users can't save a key.
   */
  LLM_KEK_DIR: z.string().startsWith("/", "an absolute path").optional(),
  /** GitHub user ids (comma-separated) who are admins: they sign in without an invitation and hold every capability. */
  MACARON_ADMIN_USER_IDS: z
    .string()
    .regex(/^\d+(,\d+)*$/, "expected comma-separated numeric GitHub user ids")
    .transform((ids) => new Set(ids.split(",").map(Number)))
    .optional(),
});

export interface PublishedConfigEnv {
  readonly url: string;
  readonly repoId: number;
}

export interface AuthEnv {
  readonly secret: string;
  readonly githubClientId: string;
  readonly githubClientSecret: string;
  readonly adminGithubIds: ReadonlySet<number>;
}

export interface BifrostEnv {
  readonly adminUrl: string;
  readonly publicUrl: string;
  readonly username: string;
  readonly password: string;
  readonly pricingFile: string;
  readonly requestsPerMinute: number;
}

/** Every environment variable the controller reads. Parsed once at boot; the process exits if invalid. */
export const Env = RawEnv.transform((raw, ctx) => {
  const missing = (variables: Readonly<Record<string, unknown>>, why: string) => {
    for (const [name, value] of Object.entries(variables)) {
      if (value === undefined) ctx.addIssue({ code: "custom", path: [name], message: `required ${why}` });
    }
  };
  const bifrost: BifrostEnv = {
    adminUrl: raw.BIFROST_ADMIN_URL,
    publicUrl: raw.BIFROST_PUBLIC_URL,
    username: raw.BIFROST_ADMIN_USERNAME,
    password: raw.BIFROST_ADMIN_PASSWORD,
    pricingFile: raw.LLM_PRICING_FILE,
    requestsPerMinute: raw.BIFROST_REQUESTS_PER_MINUTE,
  };
  let publishedConfig: PublishedConfigEnv | undefined;
  if (raw.CONFIG_URL !== undefined || raw.CONFIG_REPO_ID !== undefined) {
    missing({ CONFIG_URL: raw.CONFIG_URL, CONFIG_REPO_ID: raw.CONFIG_REPO_ID }, "for the published configuration");
    if (raw.CONFIG_URL !== undefined && raw.CONFIG_REPO_ID !== undefined) publishedConfig = { url: raw.CONFIG_URL, repoId: raw.CONFIG_REPO_ID };
  }
  let auth: AuthEnv | undefined;
  if (raw.BETTER_AUTH_SECRET !== undefined) {
    missing(
      { GITHUB_LOGIN_CLIENT_ID: raw.GITHUB_LOGIN_CLIENT_ID, GITHUB_LOGIN_CLIENT_SECRET: raw.GITHUB_LOGIN_CLIENT_SECRET, MACARON_ADMIN_USER_IDS: raw.MACARON_ADMIN_USER_IDS },
      "for sign-in",
    );
    if (raw.GITHUB_LOGIN_CLIENT_ID !== undefined && raw.GITHUB_LOGIN_CLIENT_SECRET !== undefined && raw.MACARON_ADMIN_USER_IDS !== undefined) {
      auth = { secret: raw.BETTER_AUTH_SECRET, githubClientId: raw.GITHUB_LOGIN_CLIENT_ID, githubClientSecret: raw.GITHUB_LOGIN_CLIENT_SECRET, adminGithubIds: raw.MACARON_ADMIN_USER_IDS };
    }
  }
  return { ...raw, bifrost, publishedConfig, auth };
});
export type AppEnv = z.output<typeof Env>;

export const APP_ENV = Symbol("APP_ENV");

/** Parses the given environment, returning a readable list of problems instead of a stack trace. */
export function parseEnv(source: Readonly<Record<string, string | undefined>>): AppEnv {
  const result = Env.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((issue) => `  - ${issue.path.join(".")}: ${issue.message}`).join("\n");
    throw new Error(`Invalid environment:\n${problems}`);
  }
  return result.data;
}
