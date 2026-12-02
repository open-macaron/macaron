import { Capability } from "@open-macaron/contracts/capability";
import { z } from "zod";

// The admin forms' inputs, shared by their remote functions (server validation) and the forms
// (preflight, in the browser). The controller checks them again: these only spare a round trip.

// Records are the controller's API types, from its generated client. Type-only: erased from the
// browser bundle, so nothing of the server-only client reaches it.
import type { GetMeResponse, GetModelStatsResponse, GetMyUsageResponse, ListEndpointModelsResponse, ListEndpointsResponse, ListInvitationsResponse, ListRefusalsResponse, ListRunsData, ListRunsResponse, ListUsersResponse } from "#lib/server/controller/generated/types.gen.js";

export type Invitation = ListInvitationsResponse["invitations"][number];
export type InvitationStatus = Invitation["status"];
export type UserAccount = ListUsersResponse["users"][number];
export type Me = GetMeResponse;
export type UsagePage = GetMyUsageResponse;
export type UsageRun = UsagePage["runs"][number];
export type AdminRunsPage = ListRunsResponse;
export type AdminRun = AdminRunsPage["runs"][number];
export type AdminRefusal = ListRefusalsResponse["refusals"][number];
export type RunStatus = UsageRun["status"];
export type RunMode = NonNullable<NonNullable<ListRunsData["query"]>["mode"]>;
export type ModelStats = GetModelStatsResponse;

/** How far back the models page looks. */
export const ModelStatsRange = z.enum(["7d", "30d", "90d"]);
export type ModelStatsRange = z.infer<typeof ModelStatsRange>;

export const modelStatsRangeLabels: Readonly<Record<ModelStatsRange, string>> = {
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  "90d": "Last 3 months",
};

/** Every run mode, as the activity page's filter lists them. */
export const runModeLabels: Readonly<Record<RunMode, string>> = {
  triage: "Triage",
  plan: "Plan",
  implement: "Implement",
  address_review: "Address review",
  reproduce: "Reproduce",
  verify: "Verify",
  retro: "Retro",
  review: "Review",
  full_review: "Full review",
};

/** Every run status, as users read it. */
export const runStatusLabels: Readonly<Record<RunStatus, string>> = {
  pending: "Queued",
  dispatched: "Starting",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  aborted: "Stopped",
};

/** "Address review"; a mode this app doesn't know yet reads as the controller sent it. */
export function runModeLabel(mode: string): string {
  return isRunMode(mode) ? runModeLabels[mode] : mode;
}

function isRunMode(value: unknown): value is RunMode {
  return typeof value === "string" && Object.hasOwn(runModeLabels, value);
}

function isRunStatus(value: unknown): value is RunStatus {
  return typeof value === "string" && Object.hasOwn(runStatusLabels, value);
}

const RepoSlug = z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);
const ActivityFilter = {
  user: z.coerce.number().int().positive(),
  repo: RepoSlug,
  status: z.custom<RunStatus>(isRunStatus),
  mode: z.custom<RunMode>(isRunMode),
};

/** The activity page's filters, from its URL: shareable, and a Users row links to one user's runs. */
export const ActivityFilters = z.object({
  user: ActivityFilter.user.optional(),
  repo: ActivityFilter.repo.optional(),
  status: ActivityFilter.status.optional(),
  mode: ActivityFilter.mode.optional(),
});
export type ActivityFilters = z.infer<typeof ActivityFilters>;

/** The valid filters of a URL; a hand-edited, invalid one is ignored rather than failing the page. */
export function activityFiltersOf(params: Pick<URLSearchParams, "get">): ActivityFilters {
  const valid = <T>(schema: z.ZodType<T>, key: string): T | undefined => {
    const result = schema.safeParse(params.get(key) ?? undefined);
    return result.success ? result.data : undefined;
  };
  return { user: valid(ActivityFilter.user, "user"), repo: valid(ActivityFilter.repo, "repo"), status: valid(ActivityFilter.status, "status"), mode: valid(ActivityFilter.mode, "mode") };
}
export type Endpoint = ListEndpointsResponse["endpoints"][number];
export type EndpointModel = ListEndpointModelsResponse["models"][number];

/** GitHub's own rule: 1–39 characters, alphanumerics and single inner hyphens. */
const GitHubLogin = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9])){0,38}$/, "Enter a GitHub login, like octocat.");

/** Unchecked boxes send nothing: an absent list is an empty one, which is then refused. */
const Capabilities = z
  .array(Capability)
  .optional()
  .transform((capabilities) => [...new Set(capabilities ?? [])])
  .pipe(z.array(Capability).min(1, "Grant at least one capability."));

export const InvitationInput = z.object({ githubLogin: GitHubLogin, capabilities: Capabilities });

export const CapabilitiesInput = z.object({ userId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), capabilities: Capabilities });

export const InvitationId = z.object({ id: z.uuid() });

/**
 * The endpoint's models and prices, as Bifrost's price list (`pricing.json`): read and checked on
 * the server, then by the controller.
 */
const PricingFile = z.file("Choose the endpoint's pricing.json.").max(1_000_000, "Keep the file under 1 MB.");

const EndpointName = z.string().trim().min(2, "Name it, in 2 to 60 characters.").max(60, "Name it, in 2 to 60 characters.");
const PricingNote = z
  .string()
  .trim()
  .max(280, "Keep the note under 280 characters.")
  .optional()
  .transform((note) => (note === undefined || note === "" ? null : note));

/** A generic endpoint: any Anthropic-compatible API, with its pricing.json. */
export const EndpointInput = z.object({
  name: EndpointName,
  // The controller normalises the URL and checks its host resolves to public addresses.
  baseUrl: z
    .url({ protocol: /^https$/, error: "Enter an https:// URL, like https://api.anthropic.com." })
    .refine((value) => {
      const url = URL.parse(value);
      return url === null || (url.username === "" && url.password === "" && url.search === "" && url.hash === "");
    }, "Leave out credentials, query and fragment."),
  pricingNote: PricingNote,
  pricing: PricingFile,
});

/** OpenRouter: its base URL, models and prices are its own. */
export const OpenRouterEndpointInput = z.object({ name: EndpointName, pricingNote: PricingNote });

/** Refreshes an endpoint's catalog from its provider. */
export const SyncCatalogInput = z.object({ endpointId: z.uuid() });

export const EndpointEnabled = z.object({ id: z.uuid(), enabled: z.boolean() });

/** A new pricing document for a generic endpoint. */
export const UploadPricingInput = z.object({ endpointId: z.uuid(), pricing: PricingFile });

/** Unchecked boxes send nothing: an absent list offers no model. */
export const OfferedInput = z.object({
  endpointId: z.uuid(),
  modelIds: z
    .array(z.uuid())
    .optional()
    .transform((ids) => [...new Set(ids ?? [])]),
});

export const DefaultsInput = z.object({ endpointId: z.uuid(), modelId: z.uuid("Choose the default model."), fastModelId: z.uuid("Choose the fast model.") });
