import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { DEFAULT_MONTHLY_TOKEN_CAP, Ticket } from "@open-macaron/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MonthlyCapService } from "../../src/accounts/monthly-cap.service.ts";
import { connectAndMigrate, type Db } from "../../src/db/db.module.ts";
import { ledger, llmEndpoints, llmKeys, users } from "../../src/db/schema.ts";
import { RunsRepository } from "../../src/runs/runs.repository.ts";
import { FakeClock } from "../support/fakes.ts";
import { runContext } from "../support/fixtures.ts";
import { startPostgres } from "../support/postgres.ts";

const SETTINGS = "https://macaron.example.test/settings/key";
/** A key whose owner never touched its token cap, with no run on free models. */
const DEFAULT_TOKENS = { monthlyTokenCap: DEFAULT_MONTHLY_TOKEN_CAP, tokensUsed: 0, tokensReserved: 0 };
const clock = new FakeClock(new Date("2026-10-23T12:00:00Z"));
let container: StartedPostgreSqlContainer;
let db: Db;
let runs: RunsRepository;
let caps: MonthlyCapService;
let next = 0;
/** Each test key's id, by name. */
const keyIds = new Map<string, string>();

function keyId(name: string): string {
  const id = keyIds.get(name);
  if (id === undefined) throw new Error(`no key ${name}`);
  return id;
}

/** Sets a key's caps as the key page does; undefined leaves one unchanged. */
async function setCaps(name: string, caps: { usd?: number | null; tokens?: number | null }): Promise<void> {
  await db
    .update(llmKeys)
    .set({
      ...(caps.usd === undefined ? {} : { monthlyCapMicros: caps.usd === null ? null : Math.round(caps.usd * 1_000_000) }),
      ...(caps.tokens === undefined ? {} : { monthlyTokenCap: caps.tokens }),
    })
    .where(eq(llmKeys.id, keyId(name)));
}

/**
 * A run billed to the key `key` (named `<user>-<key>`), settled at `costUsd` on `at`, or still
 * running when `costUsd` is undefined; on free models when it has `tokens` (its ceiling, and what
 * it used once settled).
 */
async function run(key: string, limitUsd: number, costUsd?: number, at: Date = clock.now(), tokens?: { limit: number; used: number }): Promise<void> {
  next += 1;
  const thread = await runs.thread("org-x/repo-a", 3000 + next, "issue");
  const created = await runs.createRun({
    threadId: thread.id,
    ticket: Ticket.parse(`t_${String(next).padStart(43, "5")}`),
    mode: "plan",
    harness: "claude",
    model: "claude-sonnet-5-5",
    fastModel: "claude-haiku-5-5",
    context: runContext(),
    route: { mode: "plan", subject: { kind: "issue", number: 3000 + next }, checkout: { from: "defaultBranch" }, branch: `macaron/${String(3000 + next)}-plan` },
    limitMicros: Math.round(limitUsd * 1_000_000),
    tokenLimit: tokens?.limit,
    triggerGithubId: 21,
    payerId: key.slice(0, key.indexOf("-")),
    llmKeyId: keyId(key),
  });
  if (costUsd === undefined) return;
  await runs.settle(created.id, Math.round(costUsd * 1_000_000), { repo: "org-x/repo-a", org: "sandbox" }, at, tokens?.used ?? null);
  // The ledger stamps entries with the database's time: back-date this one.
  await db.update(ledger).set({ at }).where(eq(ledger.runId, created.id));
}

beforeAll(async () => {
  container = await startPostgres();
  db = await connectAndMigrate(container.getConnectionUri());
  await db.insert(users).values([
    { id: "alice", name: "Alice", email: "alice@example.test", githubId: 21, githubLogin: "alice" },
    { id: "bob", name: "Bob", email: "bob@example.test", githubId: 22, githubLogin: "bob" },
    { id: "carol", name: "Carol", email: "carol@example.test", githubId: 23, githubLogin: "carol" },
  ]);
  const [endpoint] = await db.insert(llmEndpoints).values({ name: "Anthropic API", baseUrl: "https://api.anthropic.example" }).returning({ id: llmEndpoints.id });
  if (endpoint === undefined) throw new Error("no endpoint");
  // Sealed values these tests never open.
  const sealed = { kekVersion: 1, iv: Buffer.alloc(12), ciphertext: Buffer.alloc(16), tag: Buffer.alloc(16), last4: "1234", validatedAt: clock.now() };
  const inserted = await db
    .insert(llmKeys)
    .values(
      [
        ["alice", "work"],
        ["alice", "personal"],
        ["bob", "work"],
        ["carol", "work"],
      ].map(([userId = "", name = ""]) => ({ userId, name, isDefault: name === "work", endpointId: endpoint.id, ...sealed })),
    )
    .returning({ id: llmKeys.id, userId: llmKeys.userId, name: llmKeys.name });
  for (const key of inserted) keyIds.set(`${key.userId}-${key.name}`, key.id);
  runs = new RunsRepository(db);
  caps = new MonthlyCapService(db, runs, clock);
});
afterAll(async () => {
  await db.$client.end();
  await container.stop();
});

describe("MonthlyCapService", () => {
  it("has no dollar cap until the user sets one", async () => {
    expect(await caps.month(keyId("alice-work"))).toEqual({ monthlyCapUsd: null, spentUsd: 0, reservedUsd: 0, ...DEFAULT_TOKENS });
    expect(await caps.refusal(keyId("alice-work"), 5_000_000, SETTINGS)).toBeUndefined();
  });

  it("counts this month's settled runs billed to the key, and its runs still running", async () => {
    await run("alice-work", 1, 0.75);
    await run("alice-work", 1, 3, new Date("2026-09-30T23:00:00Z"));
    await run("alice-work", 2);
    await run("alice-personal", 1, 9);
    await run("bob-work", 1, 9);
    expect(await caps.month(keyId("alice-work"))).toEqual({ monthlyCapUsd: null, spentUsd: 0.75, reservedUsd: 2, ...DEFAULT_TOKENS });
    expect(await caps.month(keyId("alice-personal"))).toEqual({ monthlyCapUsd: null, spentUsd: 9, reservedUsd: 0, ...DEFAULT_TOKENS });
  });

  it("refuses a run that could pass the cap, naming the key, until it is raised or cleared", async () => {
    await setCaps("alice-work", { usd: 5 });
    expect(await caps.month(keyId("alice-work"))).toEqual({ monthlyCapUsd: 5, spentUsd: 0.75, reservedUsd: 2, ...DEFAULT_TOKENS });
    expect(await caps.refusal(keyId("alice-work"), 2_000_000, SETTINGS)).toBeUndefined();
    expect(await caps.refusal(keyId("alice-work"), 2_500_000, SETTINGS)).toMatch(/the monthly cap of \$5\.00 on your key "work" has \$2\.25 left/);
    await setCaps("alice-work", { usd: 10 });
    expect(await caps.refusal(keyId("alice-work"), 2_500_000, SETTINGS)).toBeUndefined();
    await setCaps("alice-work", { usd: null });
    expect((await caps.month(keyId("alice-work"))).monthlyCapUsd).toBeNull();
  });

  it("is per key, even between one user's keys", async () => {
    await setCaps("alice-personal", { usd: 9 });
    expect(await caps.refusal(keyId("alice-personal"), 100_000, SETTINGS)).toMatch(/on your key "personal" has \$0\.00 left/);
    expect(await caps.refusal(keyId("alice-work"), 100_000, SETTINGS)).toBeUndefined();
    expect(await caps.refusal(keyId("bob-work"), 100_000, SETTINGS)).toBeUndefined();
  });

  it("counts the tokens of this month's settled runs on free models, and reserves the ceilings of those still running", async () => {
    const free = (limit: number, used: number) => ({ limit, used });
    await run("carol-work", 5, 0, clock.now(), free(50_000_000, 30_000_000));
    await run("carol-work", 5, 0, new Date("2026-09-30T23:00:00Z"), free(50_000_000, 45_000_000));
    await run("carol-work", 5, undefined, clock.now(), free(50_000_000, 0));
    // A paid run's tokens are recorded too, but its dollars bound it: they don't count here.
    await run("carol-work", 1, 0.5);
    expect(await caps.month(keyId("carol-work"))).toMatchObject({ monthlyTokenCap: DEFAULT_MONTHLY_TOKEN_CAP, tokensUsed: 30_000_000, tokensReserved: 50_000_000 });
  });

  it("refuses a run on free models that could pass the token cap, until it is raised or cleared", async () => {
    // 30M used and 50M reserved: a 50M run fits 130M, not 100M.
    expect(await caps.tokenRefusal(keyId("carol-work"), 50_000_000, SETTINGS)).toBeUndefined();
    await setCaps("carol-work", { tokens: 100_000_000 });
    expect(await caps.tokenRefusal(keyId("carol-work"), 50_000_000, SETTINGS)).toBe(
      `this run may use up to 50M tokens, and the monthly token cap of 100M on your key "work" has 20M left: raise it on macaron (${SETTINGS}), or wait for next month`,
    );
    await setCaps("carol-work", { tokens: null });
    expect(await caps.tokenRefusal(keyId("carol-work"), 50_000_000, SETTINGS)).toBeUndefined();
    expect((await caps.month(keyId("carol-work"))).monthlyTokenCap).toBeNull();
  });
});
