import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Capability, DEFAULT_MONTHLY_TOKEN_CAP, MAX_LLM_KEYS, type OfferedModel, type ProviderId, Ticket } from "@open-macaron/contracts";
import type { Gateway, KeyCheck } from "@open-macaron/providers";
import { desc, eq, sql } from "drizzle-orm";
import { Logger } from "@nestjs/common";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { MonthlyCapService } from "../../src/accounts/monthly-cap.service.ts";
import type { SessionUser } from "../../src/accounts/sessions.service.ts";
import { FieldRefused, FreshSessionRequired, KeyStorageUnavailable, TooManyAttempts } from "../../src/common/errors.ts";
import { connectAndMigrate, type Db } from "../../src/db/db.module.ts";
import { llmEndpointModels, llmEndpoints, llmKeyEvents, llmKeys, llmKeyTargets, users } from "../../src/db/schema.ts";
import type { EndpointRef } from "../../src/catalog/provider-registry.ts";
import { KeyRing, keyAad, SealBroken } from "../../src/keys/key-ring.ts";
import { KeyRotation } from "../../src/keys/key-rotation.ts";
import { type ChosenKey, LlmKeysService, MAX_KEY_TARGETS } from "../../src/keys/llm-keys.service.ts";
import { RunsRepository } from "../../src/runs/runs.repository.ts";
import { FakeClock } from "../support/fakes.ts";
import { runContext } from "../support/fixtures.ts";
import { startPostgres } from "../support/postgres.ts";

const GOOD = "sk-ant-good-key-0000000000001234";
const OTHER = "sk-ant-good-key-0000000000005678";
const v1 = KeyRing.of(new Map([[1, Buffer.alloc(32, 1)]]));
const v1v2 = KeyRing.of(new Map([[1, Buffer.alloc(32, 1)], [2, Buffer.alloc(32, 2)]]));

/** The endpoints, as far as these tests need them: the key decides the answer. */
const probe = (_endpoint: EndpointRef, key: string): Promise<KeyCheck> => {
  if (key.startsWith("sk-ant-good")) return Promise.resolve({ outcome: "accepted", models: ["claude-sonnet-5-5", "claude-haiku-5-5"] });
  if (key.startsWith("sk-ant-down")) return Promise.resolve({ outcome: "unreachable", reason: "no answer within 10 seconds" });
  return Promise.resolve({ outcome: "rejected", status: 401 });
};
const resolve = (host: string): Promise<readonly string[]> => Promise.resolve(host === "llm.internal.example" ? ["10.0.0.7"] : ["93.184.215.14"]);
/** What every endpoint offers here: one model its list lacks. */
const offeredModel = (id: string, name: string): OfferedModel => ({ id, name, label: null, readsImages: true, isDefault: false, isDefaultFast: false, free: false });
const SONNET_ID = "00000000-0000-4000-8000-00000000000a";
const OPUS_ID = "00000000-0000-4000-8000-00000000000b";
const models = (): Promise<OfferedModel[]> => Promise.resolve([offeredModel(SONNET_ID, "claude-sonnet-5-5"), offeredModel(OPUS_ID, "claude-opus-5-5")]);
const gateways = (provider: ProviderId): Gateway | undefined => (provider === "generic" ? { providerType: "anthropic", aliases: false } : undefined);

let container: StartedPostgreSqlContainer;
let db: Db;
/** One clock for the file, only ever moved forward: the history is ordered by it. */
const clock = new FakeClock(new Date());
/** Every line the controller logs during these tests: none may hold a key. */
const logged: string[] = [];
for (const level of ["log", "warn", "error", "debug"] satisfies (keyof Logger)[]) {
  vi.spyOn(Logger.prototype, level).mockImplementation((message: unknown) => {
    logged.push(String(message));
  });
}

let endpointId = "";
let privateEndpointId = "";
let disabledEndpointId = "";

/** The service, a second later than the last call: each event gets its own time. */
function keys(ring: KeyRing = v1): LlmKeysService {
  clock.advance(1000);
  return new LlmKeysService(db, ring, probe, resolve, models, gateways, new MonthlyCapService(db, new RunsRepository(db), clock), clock);
}

/** A deployment without LLM_KEK_DIR. */
function withoutStorage(): LlmKeysService {
  return new LlmKeysService(db, undefined, probe, resolve, models, gateways, new MonthlyCapService(db, new RunsRepository(db), clock), clock);
}

/** The service with another endpoint behind every probe. */
function probing(answer: KeyCheck): LlmKeysService {
  return new LlmKeysService(db, v1, () => Promise.resolve(answer), resolve, models, gateways, new MonthlyCapService(db, new RunsRepository(db), clock), clock);
}

function signedIn(id: string, minutesAgo = 1): SessionUser {
  return { id, githubId: id === "user-a" ? 11 : 12, githubLogin: id === "user-a" ? "alice" : "bob", name: id, image: null, role: "user", signedInAt: new Date(clock.now().getTime() - minutesAgo * 60_000) };
}

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

/** The id of `user`'s key named `name`. */
async function idOf(user: string, name: string): Promise<string> {
  const key = (await keys().mine(signedIn(user))).keys.find((candidate) => candidate.name === name);
  if (key === undefined) throw new Error(`no key ${name}`);
  return key.id;
}

beforeAll(async () => {
  container = await startPostgres();
  db = await connectAndMigrate(container.getConnectionUri());
  await db.insert(users).values([
    { id: "user-a", name: "Alice", email: "alice@example.test", githubId: 11, githubLogin: "alice", capabilities: Capability.options },
    { id: "user-b", name: "Bob", email: "bob@example.test", githubId: 12, githubLogin: "bob", capabilities: ["review"] },
  ]);
  const inserted = await db
    .insert(llmEndpoints)
    .values([
      { name: "Anthropic API", baseUrl: "https://api.anthropic.example" },
      { name: "Moved inside", baseUrl: "https://llm.internal.example" },
      { name: "Retired", baseUrl: "https://retired.example", enabled: false },
    ])
    .returning({ id: llmEndpoints.id, name: llmEndpoints.name });
  const idOf = (name: string): string => inserted.find((row) => row.name === name)?.id ?? "";
  endpointId = idOf("Anthropic API");
  privateEndpointId = idOf("Moved inside");
  disabledEndpointId = idOf("Retired");
});
afterAll(async () => {
  await db.$client.end();
  await container.stop();
});

describe("LlmKeysService", () => {
  it("refuses to store anything without a key ring", async () => {
    expect(await rejection(withoutStorage().add(signedIn("user-a"), { name: "Work", endpointId, key: GOOD }))).toBeInstanceOf(KeyStorageUnavailable);
    expect((await withoutStorage().mine(signedIn("user-a"))).storage).toBe(false);
  });

  it("needs a sign-in younger than 10 minutes to save or delete", async () => {
    expect(await rejection(keys().add(signedIn("user-a", 11), { name: "Work", endpointId, key: GOOD }))).toBeInstanceOf(FreshSessionRequired);
    expect(await rejection(keys().remove(signedIn("user-a", 11), "0a8c5f8e-7a51-4c8e-9a4e-3f1d2b6c7d8e"))).toBeInstanceOf(FreshSessionRequired);
  });

  it("refuses a disabled endpoint, and one whose host now resolves to a private address", async () => {
    const disabled = await rejection(keys().add(signedIn("user-a"), { name: "Work", endpointId: disabledEndpointId, key: GOOD }));
    expect(disabled).toBeInstanceOf(FieldRefused);
    const moved = await rejection(keys().add(signedIn("user-a"), { name: "Work", endpointId: privateEndpointId, key: GOOD }));
    expect(moved).toMatchObject({ field: "endpointId" });
    expect(String(moved)).toMatch(/private or reserved/);
  });

  it("records a key the endpoint refuses or can't check, and stores nothing", async () => {
    const refused = await rejection(keys().add(signedIn("user-a"), { name: "Work", endpointId, key: "sk-ant-wrong-000000000000abcd" }));
    expect(refused).toMatchObject({ field: "key" });
    expect(String(refused)).toMatch(/refused this key \(HTTP 401\)/);
    expect(String(await rejection(keys().add(signedIn("user-a"), { name: "Work", endpointId, key: "sk-ant-down-0000000000000000" })))).toMatch(/no answer within 10 seconds/);
    expect(await db.select().from(llmKeys).where(eq(llmKeys.userId, "user-a"))).toEqual([]);
    const history = await keys().events("user-a", 10, undefined);
    expect(history.events.map((event) => [event.kind, event.keyName, event.last4, event.detail])).toEqual([
      ["unreachable", "Work", "0000", "no answer within 10 seconds"],
      ["rejected", "Work", "abcd", "HTTP 401"],
    ]);
  });

  it("seals an accepted key, shows only its last 4 characters, makes the first the default, and names the models the endpoint lacks", async () => {
    const saved = await keys().add(signedIn("user-a"), { name: "Work", endpointId, key: GOOD });
    expect(saved.key).toMatchObject({ name: "Work", isDefault: true, last4: "1234", status: "valid", targets: [], endpoint: { id: endpointId, name: "Anthropic API", enabled: true } });
    expect(saved.key.month).toEqual({ monthlyCapUsd: null, spentUsd: 0, reservedUsd: 0, monthlyTokenCap: DEFAULT_MONTHLY_TOKEN_CAP, tokensUsed: 0, tokensReserved: 0 });
    expect(saved.missingModels).toEqual(["claude-opus-5-5"]);
    expect(JSON.stringify(await keys().mine(signedIn("user-a")))).not.toContain(GOOD);

    // Nothing in the database holds the key: a full dump, as the backups take it.
    const dump = await container.exec(["pg_dump", "--username", "macaron", "--data-only", "macaron"]);
    expect(dump.exitCode).toBe(0);
    expect(dump.output).toContain("llm_keys");
    expect(dump.output).not.toContain(GOOD.slice(0, 20));

    const [row] = await db.select().from(llmKeys).where(eq(llmKeys.userId, "user-a"));
    if (row === undefined) throw new Error("no row");
    expect(row.kekVersion).toBe(1);
    expect(v1.open(row, keyAad("user-a", endpointId))).toBe(GOOD);
    // A row copied to another user doesn't open.
    expect(() => v1.open(row, keyAad("user-b", endpointId))).toThrow(SealBroken);
  });

  it("adds a second key that isn't the default, under a name of its own", async () => {
    expect(await rejection(keys().add(signedIn("user-a"), { name: "Work", endpointId, key: OTHER }))).toMatchObject({ field: "name" });
    const saved = await keys().add(signedIn("user-a"), { name: "Personal", endpointId, key: OTHER });
    expect(saved.key).toMatchObject({ name: "Personal", isDefault: false, last4: "5678" });
    // The default first, then by name.
    expect((await keys().mine(signedIn("user-a"))).keys.map((key) => [key.name, key.isDefault])).toEqual([
      ["Work", true],
      ["Personal", false],
    ]);
  });

  it("replaces a key's secret, keeping its name and default, saying which one it replaced", async () => {
    const work = await idOf("user-a", "Work");
    const saved = await keys().replace(signedIn("user-a"), work, { key: OTHER });
    expect(saved.key).toMatchObject({ id: work, name: "Work", isDefault: true, last4: "5678" });
    const [latest] = (await keys().events("user-a", 1, undefined)).events;
    expect(latest).toMatchObject({ kind: "replaced", keyName: "Work", last4: "5678", detail: "replaces the key ending in 1234", endpointName: "Anthropic API" });
    // Another user's key is unknown here.
    expect(await rejection(keys().replace(signedIn("user-b"), work, { key: OTHER }))).toMatchObject({ field: "id" });
  });

  it("allows 5 attempts per hour, whatever their outcome", async () => {
    // user-a has made 5 attempts above (2 refused, 3 saved; a taken name never reaches the endpoint).
    expect(await rejection(keys().add(signedIn("user-a"), { name: "Spare", endpointId, key: GOOD }))).toBeInstanceOf(TooManyAttempts);
    // One save at a time per user: a concurrent one is refused before it reaches the endpoint.
    const service = keys();
    const concurrent = await Promise.allSettled([1, 2, 3].map(() => service.add(signedIn("user-b"), { name: "Work", endpointId, key: "sk-ant-wrong-0000000000000000" })));
    const reasons = concurrent.map((result): unknown => (result.status === "rejected" ? result.reason : undefined));
    expect(reasons.filter((reason) => reason instanceof TooManyAttempts)).toHaveLength(2);
    expect(reasons.filter((reason) => reason instanceof FieldRefused)).toHaveLength(1);
    clock.advance(61 * 60_000);
  });

  it("renames a key, makes another the default, and sets its caps", async () => {
    const personal = await idOf("user-a", "Personal");
    expect(await rejection(keys().update(signedIn("user-a"), personal, { name: "Work" }))).toMatchObject({ field: "name" });
    const updated = await keys().update(signedIn("user-a"), personal, { name: "Mine", isDefault: true, monthlyCapUsd: 12.5, monthlyTokenCap: null });
    expect(updated).toMatchObject({ name: "Mine", isDefault: true, month: { monthlyCapUsd: 12.5, monthlyTokenCap: null } });
    expect((await keys().mine(signedIn("user-a"))).keys.map((key) => [key.name, key.isDefault])).toEqual([
      ["Mine", true],
      ["Work", false],
    ]);
    // Fields left out stay.
    expect(await keys().update(signedIn("user-a"), personal, { monthlyCapUsd: null })).toMatchObject({ name: "Mine", isDefault: true, month: { monthlyCapUsd: null, monthlyTokenCap: null } });
    expect(await rejection(keys().update(signedIn("user-b"), personal, { name: "Stolen" }))).toMatchObject({ field: "id" });
    await keys().update(signedIn("user-a"), await idOf("user-a", "Work"), { isDefault: true });
    await keys().update(signedIn("user-a"), personal, { name: "Personal" });
  });

  it("saves a key's model picks per mode, replacing the previous ones, among what its endpoint offers", async () => {
    await db.insert(llmEndpointModels).values([
      { id: SONNET_ID, endpointId, name: "claude-sonnet-5-5", upstreamId: "claude-sonnet-5-5", readsImages: true },
      { id: OPUS_ID, endpointId, name: "claude-opus-5-5", upstreamId: "claude-opus-5-5", readsImages: true },
    ]);
    const work = await idOf("user-a", "Work");
    const saved = await keys().update(signedIn("user-a"), work, { picks: { modelId: SONNET_ID, fastModelId: null, modes: { implement: OPUS_ID, plan: OPUS_ID } } });
    expect(saved.picks).toEqual({ modelId: SONNET_ID, fastModelId: null, modes: { implement: OPUS_ID, plan: OPUS_ID } });
    const replaced = await keys().update(signedIn("user-a"), work, { picks: { modelId: null, fastModelId: null, modes: { review: SONNET_ID } } });
    expect(replaced.picks).toEqual({ modelId: null, fastModelId: null, modes: { review: SONNET_ID } });
    const unknown = "00000000-0000-4000-8000-00000000000c";
    expect(await rejection(keys().update(signedIn("user-a"), work, { picks: { modelId: null, fastModelId: null, modes: { verify: unknown } } }))).toMatchObject({ field: "modes.verify" });
    expect((await keys().mine(signedIn("user-a"))).keys.find((key) => key.id === work)?.picks.modes).toEqual({ review: SONNET_ID });
    await keys().update(signedIn("user-a"), work, { picks: { modelId: null, fastModelId: null, modes: {} } });
  });

  it("pages the history, newest first", async () => {
    const first = await keys().events("user-a", 3, undefined);
    expect(first.events).toHaveLength(3);
    expect(first.nextCursor).not.toBeNull();
    const second = await keys().events("user-a", 3, first.nextCursor ?? undefined);
    expect(second.events.map((event) => event.kind)).toEqual(["unreachable", "rejected"]);
    expect(second.nextCursor).toBeNull();
  });

  it("keeps the history append-only; it goes only with its user", async () => {
    await expect(db.update(llmKeyEvents).set({ detail: "rewritten" })).rejects.toThrow();
    await expect(db.delete(llmKeyEvents).where(eq(llmKeyEvents.userId, "user-a"))).rejects.toThrow();
    await expect(db.execute(sql`TRUNCATE llm_key_events`)).rejects.toThrow();
    await db.insert(users).values({ id: "user-gone", name: "Gone", email: "gone@example.test", githubId: 99, githubLogin: "gone" });
    await db.insert(llmKeyEvents).values({ userId: "user-gone", kind: "deleted" });
    await db.delete(users).where(eq(users.id, "user-gone"));
    expect(await db.select().from(llmKeyEvents).where(eq(llmKeyEvents.userId, "user-gone"))).toEqual([]);
  });
});

describe("LlmKeysService's targets", () => {
  const SETTINGS = "https://macaron.example.test/settings/key";

  it("bills an organisation or a repository to another key; the repository wins, whatever its case", async () => {
    const [work, personal] = [await idOf("user-a", "Work"), await idOf("user-a", "Personal")];
    await keys().setTarget(signedIn("user-a"), { target: "podman-desktop", keyId: personal });
    await keys().setTarget(signedIn("user-a"), { target: "podman-desktop/extension-bootc", keyId: work });
    await keys().setTarget(signedIn("user-a"), { target: "axel7083/sandbox", keyId: personal });
    expect((await keys().mine(signedIn("user-a"))).keys.map((key) => [key.name, key.targets])).toEqual([
      ["Work", ["podman-desktop/extension-bootc"]],
      ["Personal", ["axel7083/sandbox", "podman-desktop"]],
    ]);
    expect(await keys().keyFor("user-a", "podman-desktop/podman-desktop", SETTINGS)).toEqual({ key: { id: personal, name: "Personal", endpointId } });
    expect(await keys().keyFor("user-a", "Podman-Desktop/Extension-Bootc", SETTINGS)).toEqual({ key: { id: work, name: "Work", endpointId } });
    expect(await keys().keyFor("user-a", "AXEL7083/sandbox", SETTINGS)).toEqual({ key: { id: personal, name: "Personal", endpointId } });
    expect(await keys().keyFor("user-a", "containers/podman", SETTINGS)).toEqual({ key: { id: work, name: "Work", endpointId } });
    // Setting it again moves it.
    await keys().setTarget(signedIn("user-a"), { target: "axel7083/sandbox", keyId: work });
    expect(await keys().keyFor("user-a", "axel7083/sandbox", SETTINGS)).toEqual({ key: { id: work, name: "Work", endpointId } });
    await keys().removeTarget(signedIn("user-a"), "axel7083/sandbox");
    await keys().removeTarget(signedIn("user-a"), "axel7083/sandbox");
    expect((await keys().mine(signedIn("user-a"))).keys.flatMap((key) => key.targets)).toEqual(["podman-desktop/extension-bootc", "podman-desktop"]);
  });

  it("never names another user's key", async () => {
    expect(await rejection(keys().setTarget(signedIn("user-b"), { target: "podman-desktop", keyId: await idOf("user-a", "Work") }))).toMatchObject({ field: "keyId" });
  });

  it("refuses an account without a key, pointing at the key page", async () => {
    expect(await keys().keyFor("user-b", "podman-desktop/podman-desktop", SETTINGS)).toEqual({ refusal: expect.stringContaining(`there's none saved for this account: save one on macaron (${SETTINGS})`) });
  });

  it("falls back to the default when a key is deleted, saying so in the history", async () => {
    const personal = await idOf("user-a", "Personal");
    await keys().remove(signedIn("user-a"), personal);
    expect((await keys().mine(signedIn("user-a"))).keys.map((key) => [key.name, key.targets])).toEqual([["Work", ["podman-desktop/extension-bootc"]]]);
    expect((await keys().events("user-a", 1, undefined)).events[0]).toMatchObject({ kind: "deleted", keyName: "Personal", last4: "5678", detail: "podman-desktop fall back to the default key" });
    expect(await keys().keyFor("user-a", "podman-desktop/podman-desktop", SETTINGS)).toMatchObject({ key: { name: "Work" } });
    expect(await rejection(keys().remove(signedIn("user-a"), personal))).toMatchObject({ field: "id" });
  });

  it("refuses runs on what no key names once the default is gone", async () => {
    await keys().add(signedIn("user-a"), { name: "Bootc", endpointId, key: GOOD });
    await keys().setTarget(signedIn("user-a"), { target: "podman-desktop/extension-bootc", keyId: await idOf("user-a", "Bootc") });
    await keys().remove(signedIn("user-a"), await idOf("user-a", "Work"));
    expect((await keys().events("user-a", 1, undefined)).events[0]).toMatchObject({ kind: "deleted", keyName: "Work", detail: "it was the default key" });
    expect(await keys().keyFor("user-a", "podman-desktop/extension-bootc", SETTINGS)).toMatchObject({ key: { name: "Bootc" } });
    expect(await keys().keyFor("user-a", "containers/podman", SETTINGS)).toEqual({
      refusal: `this account has no default LLM key, and none of its keys is set for containers/podman: make one the default, or set one for containers/podman (${SETTINGS})`,
    });
  });
});

describe("LlmKeysService at a run's start", () => {
  const SETTINGS = "https://macaron.example.test/settings/key";
  let chosen: ChosenKey = { id: "", name: "", endpointId: "" };

  it("gives the endpoint and secret of the key chosen, checked with the endpoint first", async () => {
    await keys().add(signedIn("user-b"), { name: "Bob's", endpointId, key: OTHER });
    const picked = await keys().keyFor("user-b", "org-x/repo-a", SETTINGS);
    if (!("key" in picked)) throw new Error("no key");
    chosen = picked.key;
    const before = clock.now();
    expect(await keys().upstreamFor("user-b", chosen, SETTINGS)).toEqual({ upstream: { endpointId, baseUrl: "https://api.anthropic.example", key: OTHER, gateway: { providerType: "anthropic", aliases: false }, last4: "5678" } });
    const [row] = await db.select().from(llmKeys).where(eq(llmKeys.userId, "user-b"));
    expect(row?.validatedAt.getTime()).toBeGreaterThan(before.getTime());
    // Never another user's key, whatever id is asked for.
    expect(await keys().upstreamFor("user-a", chosen, SETTINGS)).toEqual({ refusal: expect.stringContaining("was deleted meanwhile") });
  });

  it("records the run in the key's history, with its thread", async () => {
    const runs = new RunsRepository(db);
    const thread = await runs.thread("org-x/repo-a", 77, "pull");
    const run = await runs.createRun({
      threadId: thread.id,
      ticket: Ticket.parse(`t_${"9".repeat(43)}`),
      mode: "review",
      harness: "claude",
      model: "claude-sonnet-5-5",
      fastModel: "claude-haiku-5-5",
      context: runContext(),
      route: { mode: "review", subject: { kind: "pullRequest", number: 77 }, checkout: { from: "defaultBranch" }, branch: "macaron/77-review" },
      limitMicros: 500_000,
      triggerGithubId: 12,
      payerId: "user-b",
      llmKeyId: chosen.id,
    });
    await keys().recordUse("user-b", run.id, chosen, { endpointId, last4: "5678" });
    const [latest] = (await keys().events("user-b", 1, undefined)).events;
    expect(latest).toMatchObject({ kind: "used", keyName: "Bob's", last4: "5678", thread: { repo: "org-x/repo-a", number: 77, kind: "pull" } });
    expect((await keys().mine(signedIn("user-b"))).keys[0]?.month.reservedUsd).toBe(0.5);
  });

  it("marks a key the endpoint now refuses, and refuses the run", async () => {
    await db.update(llmKeys).set({ last4: "9999" }).where(eq(llmKeys.id, chosen.id));
    expect(await probing({ outcome: "rejected", status: 401 }).upstreamFor("user-b", chosen, SETTINGS)).toEqual({ refusal: expect.stringContaining(`refused this account's LLM key "Bob's" (HTTP 401)`) });
    expect((await keys().mine(signedIn("user-b"))).keys[0]?.status).toBe("rejected");
    expect((await keys().events("user-b", 1, undefined)).events[0]).toMatchObject({ kind: "rejected", keyName: "Bob's", detail: "HTTP 401 before a run" });
    // Until it's saved again, no run asks the endpoint.
    expect(await keys().upstreamFor("user-b", chosen, SETTINGS)).toEqual({ refusal: expect.stringContaining("save it again, or another one") });
  });

  it("refuses without marking when the endpoint can't be reached, and when its endpoint is disabled", async () => {
    await db.update(llmKeys).set({ status: "valid" }).where(eq(llmKeys.id, chosen.id));
    expect(await probing({ outcome: "unreachable", reason: "no answer within 10 seconds" }).upstreamFor("user-b", chosen, SETTINGS)).toEqual({ refusal: expect.stringContaining("couldn't be reached") });
    expect((await keys().mine(signedIn("user-b"))).keys[0]?.status).toBe("valid");
    await db.update(llmEndpoints).set({ enabled: false }).where(eq(llmEndpoints.id, endpointId));
    expect(await keys().upstreamFor("user-b", chosen, SETTINGS)).toEqual({ refusal: expect.stringContaining("which an administrator disabled") });
    await db.update(llmEndpoints).set({ enabled: true }).where(eq(llmEndpoints.id, endpointId));
  });

  it("refuses a key it can't read rather than failing the run later", async () => {
    expect(await withoutStorage().upstreamFor("user-b", chosen, SETTINGS)).toEqual({ refusal: expect.stringContaining("can't be read on this deployment") });
  });
});

describe("logs", () => {
  it("never hold a key, refused or saved", () => {
    expect(logged.some((line) => line.includes("saved a key"))).toBe(true);
    expect(logged.some((line) => line.includes("not saved: rejected"))).toBe(true);
    for (const line of logged) expect(line).not.toMatch(/sk-ant-(good|wrong|down)-key|sk-ant-(wrong|down)-0/);
  });
});

describe("KeyRotation", () => {
  it("re-seals every key under the newest version, then old versions can be retired", async () => {
    const report = await new KeyRotation(db, v1v2).rotate();
    // user-a's key, and user-b's saved above.
    expect(report).toEqual({ current: 2, resealed: 2, unreadable: 0 });
    const [row] = await db.select().from(llmKeys).where(eq(llmKeys.userId, "user-a"));
    if (row === undefined) throw new Error("no row");
    expect(row.kekVersion).toBe(2);
    const v2 = KeyRing.of(new Map([[2, Buffer.alloc(32, 2)]]));
    expect(v2.open(row, keyAad("user-a", endpointId))).toBe(GOOD);
    expect(await new KeyRotation(db, v2).rotate()).toEqual({ current: 2, resealed: 0, unreadable: 0 });
  });

  it("counts keys under a version the ring no longer has", async () => {
    const v3 = KeyRing.of(new Map([[3, Buffer.alloc(32, 3)]]));
    expect(await new KeyRotation(db, v3).rotate()).toEqual({ current: 3, resealed: 0, unreadable: 2 });
  });
});

describe("LlmKeysService's limits", () => {
  // Sealed values these tests never open, after the rotation tests: they would count them.
  const sealed = { kekVersion: 1, iv: Buffer.alloc(12), ciphertext: Buffer.alloc(16), tag: Buffer.alloc(16), last4: "0000", validatedAt: new Date() };

  it("keeps 10 keys per user, refusing an 11th before it reaches the endpoint", async () => {
    await db.insert(users).values({ id: "user-c", name: "Carol", email: "carol@example.test", githubId: 13, githubLogin: "carol" });
    await db.insert(llmKeys).values(Array.from({ length: MAX_LLM_KEYS }, (_, index) => ({ userId: "user-c", name: `Key ${String(index)}`, isDefault: index === 0, endpointId, ...sealed })));
    const before = (await keys().events("user-c", 10, undefined)).events.length;
    expect(await rejection(keys().add(signedIn("user-c"), { name: "One more", endpointId, key: GOOD }))).toMatchObject({ field: "name", message: "You have 10 keys already: delete one first." });
    expect((await keys().events("user-c", 10, undefined)).events).toHaveLength(before);
  });

  it("names at most 200 organisations and repositories per user; moving one is never refused", async () => {
    const [first] = await db.select({ id: llmKeys.id }).from(llmKeys).where(eq(llmKeys.userId, "user-c"));
    if (first === undefined) throw new Error("no key");
    await db.insert(llmKeyTargets).values(Array.from({ length: MAX_KEY_TARGETS }, (_, index) => ({ userId: "user-c", target: `org-${String(index)}`, keyId: first.id })));
    expect(await rejection(keys().setTarget(signedIn("user-c"), { target: "one-more", keyId: first.id }))).toMatchObject({ field: "target" });
    await keys().setTarget(signedIn("user-c"), { target: "org-7", keyId: first.id });
  });

  it("records the key a refused replacement was for", async () => {
    const [first] = await db.select({ id: llmKeys.id }).from(llmKeys).where(eq(llmKeys.userId, "user-c"));
    if (first === undefined) throw new Error("no key");
    await rejection(keys().replace(signedIn("user-c"), first.id, { key: "sk-ant-wrong-000000000000ffff" }));
    const [latest] = await db.select().from(llmKeyEvents).where(eq(llmKeyEvents.userId, "user-c")).orderBy(desc(llmKeyEvents.at));
    expect(latest).toMatchObject({ kind: "rejected", keyId: first.id, last4: "ffff" });
  });
});

