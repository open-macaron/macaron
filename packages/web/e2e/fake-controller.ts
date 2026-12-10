/**
 * A stand-in for the controller's API, for the end-to-end tests only: in-memory, reset before each
 * test. Every request body and response it sends is checked against the Zod schemas generated
 * from the controller's OpenAPI document, so it can't drift from the real API.
 */
import { randomUUID } from "node:crypto";
import { createServer, type IncomingMessage } from "node:http";
import { readFileSync } from "node:fs";
import { DEFAULT_MONTHLY_TOKEN_CAP, PricingDocument } from "@open-macaron/contracts";
import { type CatalogModel, generic, openrouter } from "@open-macaron/providers";
import { OPENROUTER_FEED } from "./openrouter-feed.ts";
import type { z } from "zod";
import {
  zApproveEndpointBody,
  zApproveEndpointResponse,
  zCreateInvitationBody,
  zCreateInvitationResponse,
  zGetMeResponse,
  zAddMyLlmKeyBody,
  zAddMyLlmKeyResponse,
  zGetMyLlmKeyEventsResponse,
  zGetMyLlmKeysResponse,
  zGetMyUsageResponse,
  zGetModelStatsResponse,
  zListEndpointModelsResponse,
  zListEndpointsResponse,
  zSetEndpointDefaultsBody,
  zSetEndpointDefaultsResponse,
  zSetEndpointOfferedModelsBody,
  zSetEndpointOfferedModelsResponse,
  zSyncEndpointCatalogResponse,
  zUploadEndpointPricingBody,
  zUploadEndpointPricingResponse,
  zListInvitationsResponse,
  zListOrgsResponse,
  zListRefusalsResponse,
  zListRunsResponse,
  zListUsersResponse,
  zRemoveMyLlmKeyTargetQuery,
  zReplaceMyLlmKeyBody,
  zReplaceMyLlmKeyResponse,
  zSetMyLlmKeyTargetBody,
  zSetEndpointEnabledBody,
  zSetEndpointEnabledResponse,
  zSetUserCapabilitiesBody,
  zSetUserCapabilitiesResponse,
  zUpdateMyLlmKeyBody,
  zUpdateMyLlmKeyResponse,
} from "../src/lib/server/controller/generated/zod.gen.ts";
import { PORTS } from "./ports.ts";

type User = z.infer<typeof zListUsersResponse>["users"][number];
type Invitation = z.infer<typeof zListInvitationsResponse>["invitations"][number];
type Endpoint = z.infer<typeof zListEndpointsResponse>["endpoints"][number];
type EndpointModel = z.infer<typeof zListEndpointModelsResponse>["models"][number];
type LlmKey = z.infer<typeof zGetMyLlmKeysResponse>["keys"][number];
/** A key as the fake keeps it: what it pays for and its month are worked out when it is shown. */
type StoredKey = Omit<LlmKey, "targets" | "month"> & { monthlyCapUsd: number | null; monthlyTokenCap: number | null };
type LlmKeyEvent = z.infer<typeof zGetMyLlmKeyEventsResponse>["events"][number];
type Run = z.infer<typeof zGetMyUsageResponse>["runs"][number];
type AdminRun = z.infer<typeof zListRunsResponse>["runs"][number];
type Refusal = z.infer<typeof zListRefusalsResponse>["refusals"][number];


/** The pinned price list, as the default endpoint's seed. */
const PINNED = PricingDocument.parse(JSON.parse(readFileSync(new URL("../../../deploy/bifrost/pricing.json", import.meta.url), "utf8")));
/** The price fields the admin page shows; the real catalog keeps every field Bifrost bills by. */
const SHOWN = new Set(["input_cost_per_token", "output_cost_per_token", "cache_read_input_token_cost", "cache_creation_input_token_cost"]);

const NO_PICKS: LlmKey["picks"] = { modelId: null, fastModelId: null, modes: {} };

export const SESSION_COOKIE = "__Secure-macaron.session_token";
const DAY = 86_400_000;
/** One page and a bit of /v1/orgs: an org without repositories, a repository not ready, a fallback one, then ready ones. */
const ORG_ROWS: z.infer<typeof zListOrgsResponse>["rows"] = [
  { org: "empty-org", repo: null, fork: null, fallback: false },
  { org: "open-macaron", repo: "open-macaron/sandbox-b", fork: null, fallback: false },
  { org: "open-macaron", repo: "open-macaron/unlisted", fork: "macaron-bot/a1b2c3-unlisted", fallback: true },
  ...Array.from({ length: 27 }, (_, index) => ({ org: "open-macaron", repo: `open-macaron/repo-${String(index)}`, fork: `macaron-bot/x1y2z3-repo-${String(index)}`, fallback: false })),
];
const ALL: User["capabilities"] = ["triage", "plan", "implement", "reproduce", "verify", "review", "remember"];

interface State {
  users: User[];
  invitations: Invitation[];
  endpoints: Endpoint[];
  /** By endpoint id: its catalog, as the controller stores it (parsed by the real generic provider). */
  catalogs: Map<string, EndpointModel[]>;
  /** By user id, in the order they were added. */
  keys: Map<string, StoredKey[]>;
  /** By user id: organisation or repository → key id. */
  targets: Map<string, Map<string, string>>;
  keyEvents: Map<string, LlmKeyEvent[]>;
  /** defunkt's runs: what /v1/me/usage lists. */
  runs: Run[];
  /** Everyone's, newest first: what /v1/admin/runs lists. */
  adminRuns: AdminRun[];
  refusals: Refusal[];
  /** By user id: when each closed the onboarding. /__forget-onboarding removes one. */
  onboarded: Map<string, string>;
  /** Set by /__break-orgs: /v1/orgs answers 500. */
  orgsBroken: boolean;
  /** Session renewals the browser asked for (through the edge), counted for the session test. */
  renewals: number;
}

function fresh(): State {
  const now = Date.now();
  const at = (days: number): string => new Date(now + days * DAY).toISOString();
  const users: User[] = [
    { id: "usrAdmin01", githubId: 583231, githubLogin: "octocat", name: "The Octocat", avatarUrl: null, role: "admin", capabilities: ALL, createdAt: at(-40), lastSignInAt: at(0) },
    { id: "usrDefunkt", githubId: 2, githubLogin: "defunkt", name: "Chris Wanstrath", avatarUrl: null, role: "user", capabilities: ["review"], createdAt: at(-20), lastSignInAt: at(-2) },
  ];
  const invitations: Invitation[] = [
    { id: randomUUID(), githubId: 7, githubLogin: "hubot", capabilities: ["triage", "plan"], invitedBy: "octocat", createdAt: at(-1), expiresAt: at(6), status: "pending" },
  ];
  const endpoints: Endpoint[] = [
    { id: randomUUID(), name: "Anthropic API", provider: "generic", baseUrl: "https://api.anthropic.com", enabled: true, pricingNote: null, createdBy: null, createdAt: at(-40) },
  ];
  // The default endpoint was seeded with the pinned list, as the catalogs' migration does.
  const catalogs = new Map<string, EndpointModel[]>();
  for (const endpoint of endpoints) catalogs.set(endpoint.id, defaults(catalogOf(PINNED, [], at(-40), "seed")));
  const modes = ["review", "plan", "implement", "triage", "verify"];
  const runs: Run[] = Array.from({ length: 31 }, (_, i) => ({
    id: randomUUID(),
    repo: "open-macaron/macaron",
    number: 1200 + i,
    kind: i % 2 === 0 ? "issue" : "pull",
    mode: modes[i % modes.length] ?? "triage",
    status: i === 0 ? "running" : "completed",
    model: "claude-sonnet-5-5",
    costUsd: i === 0 ? null : 0.5,
    tokensUsed: i === 0 ? null : 1_250_000,
    createdAt: at(-i / 10),
  }));
  const defunkt = { githubId: 2, login: "defunkt", name: "Chris Wanstrath", avatarUrl: null, hasAccount: true };
  const details = (run: Run, asker: AdminRun["asker"]): AdminRun => ({
    ...run,
    asker,
    triggerUrl: `https://github.com/${run.repo}/issues/${String(run.number)}#issuecomment-${String(run.number)}`,
    instruction: `@macaron-bot ${run.mode}`,
    runUrl: `https://github.com/open-macaron/runner/actions/runs/${String(run.number)}`,
    prNumber: null,
    limitUsd: 2,
    failure: null,
    finishedAt: run.costUsd === null ? null : run.createdAt,
  });
  const adminRuns: AdminRun[] = [
    details(
      { id: randomUUID(), repo: "open-macaron/sandbox", number: 7, kind: "issue", mode: "implement", status: "failed", model: "claude-opus-5-5", costUsd: 1.25, tokensUsed: 3_400_000, createdAt: at(0) },
      { githubId: 583231, login: "octocat", name: "The Octocat", avatarUrl: null, hasAccount: true },
    ),
    details(
      { id: randomUUID(), repo: "open-macaron/sandbox", number: 8, kind: "pull", mode: "address_review", status: "completed", model: "claude-sonnet-5-5", costUsd: 0.4, tokensUsed: 2_000, createdAt: at(-0.05) },
      { githubId: 9001, login: "review-bot", name: null, avatarUrl: null, hasAccount: false },
    ),
    ...runs.map((run) => details(run, defunkt)),
  ].map((run) => (run.number === 7 ? { ...run, failure: "the agent ran out of turns before finishing", prNumber: 9 } : run));
  const refusals: Refusal[] = [
    { id: randomUUID(), repo: "open-macaron/sandbox", number: 11, kind: "issue", author: "defunkt", authorId: 2, url: "https://github.com/open-macaron/sandbox/issues/11#issuecomment-1", reason: "@defunkt may not ask for implement: an admin grants it on the Users page", createdAt: at(-0.2) },
    { id: randomUUID(), repo: "open-macaron/macaron", number: 12, kind: "pull", author: "octocat", authorId: 583231, url: "https://github.com/open-macaron/macaron/pull/12#issuecomment-2", reason: null, createdAt: at(-3) },
  ];
  // defunkt's runs were billed to a key: theirs, saved long ago.
  const [anthropic] = endpoints;
  const keys = new Map<string, StoredKey[]>();
  if (anthropic !== undefined) {
    const endpoint = { id: anthropic.id, name: anthropic.name, baseUrl: anthropic.baseUrl, pricingNote: anthropic.pricingNote, enabled: true };
    keys.set("usrDefunkt", [{ id: randomUUID(), name: "Personal", isDefault: true, endpoint, last4: "4321", status: "valid", validatedAt: at(-1), createdAt: at(-20), updatedAt: at(-1), monthlyCapUsd: null, monthlyTokenCap: DEFAULT_MONTHLY_TOKEN_CAP, picks: NO_PICKS }]);
  }
  return { users, invitations, endpoints, catalogs, keys, targets: new Map(), keyEvents: new Map(), runs, adminRuns, refusals, onboarded: new Map(users.map((user) => [user.id, user.createdAt])), orgsBroken: false, renewals: 0 };
}

let state = fresh();

interface Reply {
  readonly status: number;
  /** Already checked against its schema; undefined for 204. */
  readonly body: unknown;
  readonly headers: Readonly<Record<string, string>>;
}

/** An answer, checked against the API's schema first: a fake that drifts from the API fails the test that relies on it. */
function reply<T>(status: number, schema: z.ZodType<T> | undefined, body: T, headers: Readonly<Record<string, string>> = {}): Reply {
  return { status, body: schema === undefined ? body : schema.parse(body), headers };
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  return chunks.length === 0 ? {} : JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** The session cookie's value names the user in these tests: `octocat` (admin) or `defunkt`. */
function signedIn(request: IncomingMessage): User | undefined {
  const value = /__Secure-macaron\.session_token=([^;]+)/.exec(request.headers.cookie ?? "")?.[1];
  return state.users.find((user) => user.githubLogin === value);
}

const sessionCookie = (value: string, maxAge: number): string => `${SESSION_COOKIE}=${value}; Max-Age=${String(maxAge)}; Path=/; HttpOnly; Secure; SameSite=Lax`;

/** The user named by `login` hasn't closed the onboarding anymore. */
function forgetOnboarding(login: string | null): User | undefined {
  const user = state.users.find((candidate) => candidate.githubLogin === login);
  if (user !== undefined) state.onboarded.delete(user.id);
  return user;
}

async function route(request: IncomingMessage): Promise<Reply> {
  const url = new URL(request.url ?? "/", "http://fake");
  const method = request.method ?? "GET";
  if (method === "POST" && url.pathname === "/__reset") {
    state = fresh();
    return reply(200, undefined, { reset: true });
  }
  if (method === "POST" && url.pathname === "/__break-orgs") {
    state.orgsBroken = true;
    return reply(200, undefined, { broken: true });
  }
  if (url.pathname === "/__renewals") return reply(200, undefined, { renewals: state.renewals });
  if (method === "POST" && url.pathname === "/__forget-onboarding") {
    forgetOnboarding(url.searchParams.get("as"));
    return reply(200, undefined, { forgotten: true });
  }

  // For `pnpm dev:fake` only: the dev server proxies /api/auth here, so this sets the session cookie
  // on its origin. `as` names a fake user.
  if (url.pathname === "/api/auth/__dev-sign-in") {
    // Signed in afresh: the onboarding opens, as at a first sign-in.
    const as = forgetOnboarding(url.searchParams.get("as") ?? "defunkt")?.githubLogin ?? "defunkt";
    return reply(302, undefined, undefined, { "set-cookie": sessionCookie(as, 604_800), location: "/" });
  }

  const user = signedIn(request);
  if (url.pathname === "/api/auth/get-session") {
    if (user === undefined) return reply(200, undefined, null);
    const body = {
      session: { id: "s1", token: "t1", userId: user.id, expiresAt: new Date(Date.now() + 7 * DAY).toISOString(), createdAt: user.createdAt, updatedAt: user.createdAt },
      user: { id: user.id, name: user.name, email: `${user.githubLogin}@example.test`, emailVerified: false, image: null, githubId: user.githubId, githubLogin: user.githubLogin, role: user.role, createdAt: user.createdAt, updatedAt: user.createdAt },
    };
    // As better-auth does for a session last renewed over a day ago: a fresh 7-day cookie. Only the
    // browser's own call (through the edge) can pass it on.
    if (request.headers["x-through-edge"] === "1") {
      state.renewals += 1;
      return reply(200, undefined, body, { "set-cookie": sessionCookie(user.githubLogin, 604_800) });
    }
    return reply(200, undefined, body);
  }
  if (method === "POST" && url.pathname === "/api/auth/sign-out") return reply(200, undefined, { success: true }, { "set-cookie": sessionCookie("", 0) });

  if (user === undefined) return reply(401, undefined, { error: "sign_in_required" });
  if (url.pathname === "/v1/me") {
    return reply(200, zGetMeResponse, { githubId: user.githubId, githubLogin: user.githubLogin, name: user.name, avatarUrl: user.avatarUrl, role: user.role, capabilities: user.capabilities, onboardedAt: state.onboarded.get(user.id) ?? null });
  }
  if (method === "PUT" && url.pathname === "/v1/me/onboarding") {
    if (!state.onboarded.has(user.id)) state.onboarded.set(user.id, new Date().toISOString());
    return reply(204, undefined, undefined);
  }
  if (url.pathname === "/v1/orgs") {
    if (state.orgsBroken) return reply(500, undefined, { error: "internal" });
    const after = url.searchParams.get("after");
    const start = after === null ? 0 : Number(after);
    const limit = Number(url.searchParams.get("limit") ?? "25");
    const end = start + limit;
    return reply(200, zListOrgsResponse, { rows: ORG_ROWS.slice(start, end), nextCursor: end < ORG_ROWS.length ? String(end) : null });
  }
  if (url.pathname === "/v1/me/usage") {
    const limit = Number(url.searchParams.get("limit") ?? "25");
    const before = url.searchParams.get("before");
    const start = before === null ? 0 : state.runs.findIndex((run) => run.id === before) + 1;
    const page = state.runs.slice(start, start + limit);
    const settled = state.runs.filter((run) => run.costUsd !== null);
    return reply(200, zGetMyUsageResponse, {
      runs: page,
      nextCursor: start + limit < state.runs.length ? (page.at(-1)?.id ?? null) : null,
      monthUsd: settled.reduce((sum, run) => sum + (run.costUsd ?? 0), 0),
      monthRuns: settled.length,
    });
  }
  if (url.pathname.startsWith("/v1/me/llm-key")) return llmKeyRoute(url, method, user, request);
  if (user.role !== "admin") return reply(403, undefined, { error: "forbidden" });

  if (url.pathname === "/v1/admin/models") return reply(200, zGetModelStatsResponse, modelStats(url.searchParams.get("range") ?? "30d"));

  if (url.pathname === "/v1/admin/runs") {
    const { user: asker, repo, status, mode } = Object.fromEntries(url.searchParams);
    const matching = state.adminRuns.filter((run) => (asker === undefined || String(run.asker.githubId) === asker) && (repo === undefined || run.repo === repo) && (status === undefined || run.status === status) && (mode === undefined || run.mode === mode));
    const { page, nextCursor } = paged(matching, url);
    return reply(200, zListRunsResponse, {
      runs: page,
      nextCursor,
      monthUsd: matching.reduce((sum, run) => sum + (run.costUsd ?? 0), 0),
      monthRuns: matching.length,
      monthFailed: matching.filter((run) => run.status === "failed").length,
    });
  }
  if (url.pathname === "/v1/admin/refusals") {
    const { user: asker, repo } = Object.fromEntries(url.searchParams);
    const matching = state.refusals.filter((refusal) => (asker === undefined || String(refusal.authorId) === asker) && (repo === undefined || refusal.repo === repo));
    const { page, nextCursor } = paged(matching, url);
    return reply(200, zListRefusalsResponse, { refusals: page, nextCursor });
  }
  if (url.pathname === "/v1/admin/invitations" && method === "GET") return reply(200, zListInvitationsResponse, { invitations: state.invitations });
  if (url.pathname === "/v1/admin/invitations" && method === "POST") {
    const body = zCreateInvitationBody.parse(await readJson(request));
    if (body.githubLogin === "nobody") return reply(409, undefined, { error: "field_refused", field: "githubLogin", message: "No GitHub account is called @nobody." });
    if (state.invitations.some((invitation) => invitation.status === "pending" && invitation.githubLogin === body.githubLogin)) {
      return reply(409, undefined, { error: "field_refused", field: "githubLogin", message: `@${body.githubLogin} already has a pending invitation.` });
    }
    const invitation: Invitation = { id: randomUUID(), githubId: 900 + state.invitations.length, githubLogin: body.githubLogin, capabilities: body.capabilities, invitedBy: user.githubLogin, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 7 * DAY).toISOString(), status: "pending" };
    state.invitations = [invitation, ...state.invitations];
    return reply(201, zCreateInvitationResponse, invitation);
  }
  const revoke = /^\/v1\/admin\/invitations\/([^/]+)\/revoke$/.exec(url.pathname);
  if (revoke !== null && method === "POST") {
    state.invitations = state.invitations.map((invitation) => (invitation.id === revoke[1] && invitation.status === "pending" ? { ...invitation, status: "revoked" } : invitation));
    return reply(204, undefined, undefined);
  }
  if (url.pathname === "/v1/admin/endpoints" && method === "GET") return reply(200, zListEndpointsResponse, { endpoints: state.endpoints });
  if (url.pathname === "/v1/admin/endpoints" && method === "POST") {
    const body = zApproveEndpointBody.parse(await readJson(request));
    const baseUrl = body.provider === "generic" ? body.baseUrl : "https://openrouter.ai/api";
    // As the controller does for a host resolving to a private address.
    if (new URL(baseUrl).hostname.endsWith(".internal")) return reply(409, undefined, { error: "field_refused", field: "baseUrl", message: "This host resolves to a private or reserved address." });
    if (state.endpoints.some((endpoint) => endpoint.provider === body.provider && endpoint.baseUrl === baseUrl)) {
      return reply(409, undefined, { error: "field_refused", field: body.provider === "generic" ? "baseUrl" : "provider", message: "This endpoint is approved already: enable it rather than adding it again." });
    }
    const endpoint: Endpoint = { id: randomUUID(), name: body.name, provider: body.provider, baseUrl, enabled: true, pricingNote: body.pricingNote ?? null, createdBy: user.githubLogin, createdAt: new Date().toISOString() };
    state.endpoints = [...state.endpoints, endpoint];
    state.catalogs.set(endpoint.id, body.provider === "generic" ? catalogOf(body.pricing, [], new Date().toISOString(), "upload") : await feedCatalog([], new Date().toISOString()));
    return reply(201, zApproveEndpointResponse, endpoint);
  }
  const enabled = /^\/v1\/admin\/endpoints\/([^/]+)\/enabled$/.exec(url.pathname);
  if (enabled !== null && method === "PUT") {
    const body = zSetEndpointEnabledBody.parse(await readJson(request));
    state.endpoints = state.endpoints.map((endpoint) => (endpoint.id === enabled[1] ? { ...endpoint, enabled: body.enabled } : endpoint));
    const updated = state.endpoints.find((endpoint) => endpoint.id === enabled[1]);
    if (updated === undefined) return reply(409, undefined, { error: "field_refused", field: "id", message: "This endpoint no longer exists." });
    return reply(200, zSetEndpointEnabledResponse, updated);
  }
  const catalogRoute = /^\/v1\/admin\/endpoints\/([^/]+)\/(models|pricing|offered|defaults|sync)$/.exec(url.pathname);
  if (catalogRoute !== null) return catalogReply(catalogRoute[1] ?? "", catalogRoute[2] ?? "", method, request);
  if (url.pathname === "/v1/admin/users") return reply(200, zListUsersResponse, { users: state.users });
  const capabilities = /^\/v1\/admin\/users\/([^/]+)\/capabilities$/.exec(url.pathname);
  if (capabilities !== null && method === "PUT") {
    const body = zSetUserCapabilitiesBody.parse(await readJson(request));
    state.users = state.users.map((candidate) => (candidate.id === capabilities[1] ? { ...candidate, capabilities: body.capabilities } : candidate));
    const updated = state.users.find((candidate) => candidate.id === capabilities[1]);
    if (updated === undefined) return reply(409, undefined, { error: "field_refused", field: "userId", message: "This user no longer exists." });
    return reply(200, zSetUserCapabilitiesResponse, updated);
  }
  return reply(404, undefined, { error: "not_found" });
}

/** A page of a newest-first list; the cursor is the last row's id. */
function paged<T extends { readonly id: string }>(rows: readonly T[], url: URL): { page: T[]; nextCursor: string | null } {
  const limit = Number(url.searchParams.get("limit") ?? "25");
  const before = url.searchParams.get("before");
  const start = before === null ? 0 : rows.findIndex((row) => row.id === before) + 1;
  const page = rows.slice(start, start + limit);
  return { page, nextCursor: start + limit < rows.length ? (page.at(-1)?.id ?? null) : null };
}

/** A pricing document as the controller stores it: models it can't price are kept, unpriced and not offered. */
function catalogOf(document: z.infer<typeof zUploadEndpointPricingBody>["pricing"], before: readonly EndpointModel[], at: string, source: "seed" | "upload"): EndpointModel[] {
  if (generic.catalog.kind !== "upload") throw new Error("generic endpoints are priced by upload");
  const parsed = generic.catalog.parse(PricingDocument.parse(document)).models;
  const listed = parsed.map((model): EndpointModel => {
    const previous = before.find((candidate) => candidate.name === model.name);
    const price: EndpointModel["price"] = "unpriced" in model.price ? null : model.price.free ? model.price : { free: false, patch: Object.fromEntries(Object.entries(model.price.patch).filter(([field]) => SHOWN.has(field))) };
    return {
      id: previous?.id ?? randomUUID(),
      name: model.name,
      upstreamId: model.upstreamId,
      label: null,
      readsImages: model.readsImages,
      offered: price !== null && (previous === undefined || (previous.offered && previous.price !== null)),
      price,
      priced: price === null ? null : { source, at },
      isDefault: previous?.isDefault ?? false,
      isDefaultFast: previous?.isDefaultFast ?? false,
    };
  });
  const dropped = before.filter((model) => !parsed.some((candidate) => candidate.name === model.name)).map((model) => ({ ...model, offered: false, price: null, priced: null }));
  return [...listed, ...dropped].sort((a, b) => a.name.localeCompare(b.name));
}

/** The fake OpenRouter's list, read by the real provider. */
async function readFeed(): Promise<CatalogModel[]> {
  if (openrouter.catalog.kind !== "feed") throw new Error("OpenRouter publishes its catalog");
  const body = JSON.stringify({ data: OPENROUTER_FEED });
  return [...(await openrouter.catalog.fetch({ baseUrl: "https://openrouter.ai/api", http: () => Promise.resolve({ status: 200, body }) })).models];
}

/** OpenRouter's catalog as the controller stores it: new models unoffered. */
async function feedCatalog(before: readonly EndpointModel[], at: string): Promise<EndpointModel[]> {
  return (await readFeed())
    .map((model): EndpointModel => {
      const previous = before.find((candidate) => candidate.name === model.name);
      const price: EndpointModel["price"] = "unpriced" in model.price || model.price.free ? null : { free: false, patch: Object.fromEntries(Object.entries(model.price.patch).filter(([field]) => SHOWN.has(field))) };
      return {
        id: previous?.id ?? randomUUID(),
        name: model.name,
        upstreamId: model.upstreamId,
        label: model.label ?? null,
        readsImages: model.readsImages,
        offered: price !== null && (previous?.offered ?? false),
        price,
        priced: price === null ? null : { source: "feed", at: previous?.priced?.at ?? at },
        isDefault: previous?.isDefault ?? false,
        isDefaultFast: previous?.isDefaultFast ?? false,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

/** What the fake OpenRouter can't price, with the provider's reasons. */
async function feedUnpriced(): Promise<{ name: string; reason: string }[]> {
  return (await readFeed()).flatMap((model) => ("unpriced" in model.price ? [{ name: model.name, reason: model.price.unpriced }] : []));
}

/** The configuration's models as defaults, as the catalogs' migration sets them. */
function defaults(models: EndpointModel[]): EndpointModel[] {
  return models.map((model) => ({ ...model, isDefault: model.name === "claude-sonnet-5-5", isDefaultFast: model.name === "claude-haiku-5-5" }));
}

async function catalogReply(id: string, part: string, method: string, request: IncomingMessage): Promise<Reply> {
  const models = state.catalogs.get(id);
  if (models === undefined) return reply(409, undefined, { error: "field_refused", field: "id", message: "This endpoint doesn't exist." });
  if (part === "models" && method === "GET") return reply(200, zListEndpointModelsResponse, { models });
  if (part === "pricing" && method === "PUT") {
    const updated = catalogOf(zUploadEndpointPricingBody.parse(await readJson(request)).pricing, models, new Date().toISOString(), "upload");
    state.catalogs.set(id, updated);
    const report = {
      added: updated.filter((model) => !models.some((candidate) => candidate.id === model.id)).map((model) => model.name),
      repriced: updated.filter((model) => model.price !== null && JSON.stringify(models.find((candidate) => candidate.id === model.id)?.price ?? model.price) !== JSON.stringify(model.price)).map((model) => model.name),
      unpriced: updated.filter((model) => model.price === null).map((model) => ({ name: model.name, reason: "no usable price" })),
    };
    return reply(200, zUploadEndpointPricingResponse, report);
  }
  if (part === "sync" && method === "POST") {
    const endpoint = state.endpoints.find((candidate) => candidate.id === id);
    if (endpoint?.provider !== "openrouter") return reply(409, undefined, { error: "field_refused", field: "id", message: "This endpoint's prices come from uploads, not from its provider." });
    const updated = await feedCatalog(models, new Date().toISOString());
    state.catalogs.set(id, updated);
    return reply(200, zSyncEndpointCatalogResponse, { added: updated.filter((model) => !models.some((candidate) => candidate.id === model.id)).map((model) => model.name), repriced: [], unpriced: await feedUnpriced() });
  }
  if (part === "offered" && method === "PUT") {
    const { modelIds } = zSetEndpointOfferedModelsBody.parse(await readJson(request));
    if (models.some((model) => (model.isDefault || model.isDefaultFast) && !modelIds.includes(model.id))) {
      return reply(409, undefined, { error: "field_refused", field: "modelIds", message: "The default models must stay offered: choose other defaults first." });
    }
    const updated = models.map((model) => ({ ...model, offered: modelIds.includes(model.id) }));
    state.catalogs.set(id, updated);
    return reply(200, zSetEndpointOfferedModelsResponse, { models: updated });
  }
  if (part === "defaults" && method === "PUT") {
    const body = zSetEndpointDefaultsBody.parse(await readJson(request));
    const updated = models.map((model) => ({ ...model, isDefault: model.id === body.modelId, isDefaultFast: model.id === body.fastModelId }));
    state.catalogs.set(id, updated);
    return reply(200, zSetEndpointDefaultsResponse, { models: updated });
  }
  return reply(404, undefined, { error: "not_found" });
}

/** In these tests octocat signed in a moment ago; defunkt's sign-in is too old to change a key. */
const freshUntil = (user: User): string => new Date(Date.now() + (user.githubLogin === "octocat" ? 10 : -1) * 60_000).toISOString();

function recordKeyEvent(user: User, event: Omit<LlmKeyEvent, "id" | "at" | "thread">): void {
  state.keyEvents.set(user.id, [{ id: randomUUID(), at: new Date().toISOString(), thread: null, ...event }, ...(state.keyEvents.get(user.id) ?? [])]);
}

const refused = (field: string, message: string): Reply => reply(409, undefined, { error: "field_refused", field, message });

/** What an endpoint offers its users: offered, priced models of its catalog. */
function offeredOn(endpointId: string): z.infer<typeof zGetMyLlmKeysResponse>["endpoints"][number]["models"] {
  return (state.catalogs.get(endpointId) ?? []).flatMap((model) =>
    model.offered && model.price !== null ? [{ id: model.id, name: model.name, label: model.label, readsImages: model.readsImages, isDefault: model.isDefault, isDefaultFast: model.isDefaultFast, free: model.price.free }] : [],
  );
}

/** A key as the API shows it: defunkt's runs are billed to the default key. */
function shown(user: User, key: StoredKey): LlmKey {
  const { monthlyCapUsd, monthlyTokenCap, ...rest } = key;
  const targets = [...(state.targets.get(user.id) ?? new Map<string, string>())].filter(([, keyId]) => keyId === key.id).map(([target]) => target).toSorted();
  const billed = key.isDefault ? state.runs : [];
  const month = {
    monthlyCapUsd,
    spentUsd: billed.reduce((sum, run) => sum + (run.costUsd ?? 0), 0),
    reservedUsd: billed.filter((run) => run.costUsd === null).length * 2,
    monthlyTokenCap,
    tokensUsed: key.isDefault ? 120_000_000 : 0,
    tokensReserved: 0,
  };
  return { ...rest, targets, month };
}

async function llmKeyRoute(url: URL, method: string, user: User, request: IncomingMessage): Promise<Reply> {
  const keys = state.keys.get(user.id) ?? [];
  state.keys.set(user.id, keys);
  const targets = state.targets.get(user.id) ?? new Map<string, string>();
  state.targets.set(user.id, targets);
  if (url.pathname === "/v1/me/llm-keys/events") return reply(200, zGetMyLlmKeyEventsResponse, { events: state.keyEvents.get(user.id) ?? [], nextCursor: null });
  if (url.pathname === "/v1/me/llm-key-targets") {
    if (method === "DELETE") targets.delete(zRemoveMyLlmKeyTargetQuery.parse(Object.fromEntries(url.searchParams)).target);
    if (method === "PUT") {
      const body = zSetMyLlmKeyTargetBody.parse(await readJson(request));
      if (!keys.some((key) => key.id === body.keyId)) return refused("keyId", "Choose one of your keys.");
      targets.set(body.target.toLowerCase(), body.keyId);
    }
    return reply(204, undefined, undefined);
  }
  const enabled = state.endpoints.filter((endpoint) => endpoint.enabled);
  if (url.pathname === "/v1/me/llm-keys" && method === "GET") {
    const choices = enabled.map(({ id, name, provider, baseUrl, pricingNote }) => ({ id, name, provider, baseUrl, pricingNote, models: offeredOn(id) }));
    const sorted = keys.toSorted((a, b) => Number(b.isDefault) - Number(a.isDefault) || a.name.localeCompare(b.name));
    return reply(200, zGetMyLlmKeysResponse, { keys: sorted.map((key) => shown(user, key)), endpoints: choices, storage: true, maxKeys: 10, freshUntil: freshUntil(user) });
  }
  const id = /^\/v1\/me\/llm-keys\/([0-9a-f-]{36})$/.exec(url.pathname)?.[1];
  const existing = keys.find((key) => key.id === id);
  if (url.pathname !== "/v1/me/llm-keys" && existing === undefined) return refused("id", "This key doesn't exist.");
  if (method === "PATCH" && existing !== undefined) {
    const body = zUpdateMyLlmKeyBody.parse(await readJson(request));
    if (body.name !== undefined && keys.some((key) => key !== existing && key.name === body.name)) return refused("name", "You have a key with this name already.");
    if (body.isDefault === true) for (const key of keys) key.isDefault = key === existing;
    if (body.name !== undefined) existing.name = body.name;
    if (body.monthlyCapUsd !== undefined) existing.monthlyCapUsd = body.monthlyCapUsd;
    if (body.monthlyTokenCap !== undefined) existing.monthlyTokenCap = body.monthlyTokenCap;
    if (body.picks !== undefined) {
      const offered = new Set(offeredOn(existing.endpoint.id).map((model) => model.id));
      const picked: [string, string | null][] = [["modelId", body.picks.modelId], ["fastModelId", body.picks.fastModelId], ...Object.entries(body.picks.modes).map(([mode, id]): [string, string] => [`modes.${mode}`, id])];
      for (const [field, id] of picked) {
        if (id !== null && !offered.has(id)) return refused(field, "Pick one of the models this key's endpoint offers.");
      }
      existing.picks = body.picks;
    }
    return reply(200, zUpdateMyLlmKeyResponse, shown(user, existing));
  }
  if (Date.parse(freshUntil(user)) < Date.now()) return reply(403, undefined, { error: "fresh_session_required" });
  if (method === "DELETE" && existing !== undefined) {
    keys.splice(keys.indexOf(existing), 1);
    const dropped = [...targets].filter(([, keyId]) => keyId === existing.id).map(([target]) => target);
    for (const target of dropped) targets.delete(target);
    recordKeyEvent(user, { kind: "deleted", keyName: existing.name, endpointName: existing.endpoint.name, last4: existing.last4, detail: dropped.length === 0 ? null : `${dropped.join(", ")} fall back to the default key` });
    return reply(204, undefined, undefined);
  }
  // A new key names its endpoint; a replaced one stays on its own.
  const body = existing === undefined ? zAddMyLlmKeyBody.parse(await readJson(request)) : { name: existing.name, endpointId: existing.endpoint.id, ...zReplaceMyLlmKeyBody.parse(await readJson(request)) };
  if (existing === undefined && keys.some((key) => key.name === body.name)) return refused("name", "You have a key with this name already.");
  const endpoint = enabled.find((candidate) => candidate.id === body.endpointId);
  if (endpoint === undefined) return refused("endpointId", "Choose one of the endpoints in the list.");
  const last4 = body.key.slice(-4);
  // As an endpoint refusing a key: any key containing "wrong".
  if (body.key.includes("wrong")) {
    recordKeyEvent(user, { kind: "rejected", keyName: body.name, endpointName: endpoint.name, last4, detail: "HTTP 401" });
    return refused("key", `${endpoint.name} refused this key (HTTP 401). Check it, and that it's meant for this endpoint.`);
  }
  const now = new Date().toISOString();
  const fields = { endpoint: { id: endpoint.id, name: endpoint.name, baseUrl: endpoint.baseUrl, pricingNote: endpoint.pricingNote, enabled: true }, last4, status: "valid" as const, validatedAt: now, updatedAt: now };
  if (existing !== undefined) {
    const previous = existing.last4;
    Object.assign(existing, fields);
    recordKeyEvent(user, { kind: "replaced", keyName: existing.name, endpointName: endpoint.name, last4, detail: `replaces the key ending in ${previous}` });
    return reply(200, zReplaceMyLlmKeyResponse, { key: shown(user, existing), missingModels: ["claude-opus-5-5"] });
  }
  const added: StoredKey = { id: randomUUID(), name: body.name, isDefault: !keys.some((key) => key.isDefault), createdAt: now, monthlyCapUsd: null, monthlyTokenCap: DEFAULT_MONTHLY_TOKEN_CAP, picks: NO_PICKS, ...fields };
  keys.push(added);
  recordKeyEvent(user, { kind: "created", keyName: added.name, endpointName: endpoint.name, last4, detail: null });
  return reply(201, zAddMyLlmKeyResponse, { key: shown(user, added), missingModels: ["claude-opus-5-5"] });
}

createServer((request, response) => {
  route(request)
    .catch((error: unknown): Reply => {
      console.error(error);
      return reply(500, undefined, { error: "fake_controller_failed" });
    })
    .then(({ status, body, headers }) => {
      response.writeHead(status, body === undefined ? headers : { "content-type": "application/json", ...headers });
      response.end(body === undefined ? undefined : JSON.stringify(body));
    }, (error: unknown) => {
      console.error(error);
    });
}).listen(PORTS.controller, "127.0.0.1", () => {
  console.info(`fake controller on ${String(PORTS.controller)}`);
});

/** Each model's runs over the range: a free one costs $0, and runs scale with the range. */
function modelStats(range: string): z.infer<typeof zGetModelStatsResponse> {
  const days = range === "7d" ? 7 : range === "90d" ? 90 : 30;
  const models = [
    { model: "claude-sonnet-5-5", perDay: 3, avgCostUsd: 0.59, avgTokens: 1_550_000 },
    { model: "claude-opus-5-5", perDay: 1.5, avgCostUsd: 1.86, avgTokens: 2_510_000 },
    { model: "claude-haiku-5-5", perDay: 1.4, avgCostUsd: 0.09, avgTokens: 980_000 },
    { model: "claude-sonnet-4-5", perDay: 1.2, avgCostUsd: 0.93, avgTokens: 1_930_000 },
    { model: "rits/deepseek-ai/DeepSeek-V4.1-Flash-1017", perDay: 0.8, avgCostUsd: 0, avgTokens: 3_290_000 },
    { model: "claude-opus-4-5", perDay: 0.7, avgCostUsd: 0.71, avgTokens: 1_120_000 },
  ].map(({ model, perDay, avgCostUsd, avgTokens }) => {
    const runs = Math.max(1, Math.round(perDay * days));
    return { model, runs, avgCostUsd, avgTokens, totalCostUsd: avgCostUsd * runs, totalTokens: avgTokens * runs };
  });
  return { since: new Date(Math.floor(Date.now() / DAY) * DAY - (days - 1) * DAY).toISOString(), models };
}
