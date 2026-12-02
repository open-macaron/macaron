import { cpSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { MIGRATIONS_FOLDER } from "../../src/db/db.module.ts";
import { startPostgres } from "../support/postgres.ts";

/** The migration under test, hand-edited for its backfill: data written before it must survive it. */
const MIGRATION = "20261202083824_multiple_llm_keys";

let container: StartedPostgreSqlContainer;
let before = "";
const db = (): ReturnType<typeof drizzle> => drizzle({ connection: { connectionString: container.getConnectionUri(), max: 1 } });

beforeAll(async () => {
  container = await startPostgres();
  // Every migration up to this one, as production had them.
  before = mkdtempSync(join(tmpdir(), "macaron-migrations-"));
  for (const entry of readdirSync(MIGRATIONS_FOLDER)) if (entry < MIGRATION) cpSync(join(MIGRATIONS_FOLDER, entry), join(before, entry), { recursive: true });
});
afterAll(async () => {
  rmSync(before, { recursive: true, force: true });
  await container.stop();
});

const KeyRow = z.object({ user_id: z.string(), name: z.string(), is_default: z.boolean(), monthly_cap_micros: z.coerce.number().nullable(), monthly_token_cap: z.coerce.number().nullable(), id: z.uuid() });
const RunRow = z.object({ payer_id: z.string().nullable(), llm_key_id: z.uuid().nullable() });

describe(`migration ${MIGRATION}`, () => {
  it("makes each user's key their default, named after its endpoint, with their caps, and bills their past runs to it", async () => {
    const old = db();
    await migrate(old, { migrationsFolder: before });
    await old.execute(sql`
      INSERT INTO users (id, name, email, github_id, github_login, monthly_cap_micros, monthly_token_cap) VALUES
        ('alice', 'Alice', 'alice@example.test', 21, 'alice', 50000000, 200000000),
        ('bob', 'Bob', 'bob@example.test', 22, 'bob', NULL, NULL),
        ('carol', 'Carol', 'carol@example.test', 23, 'carol', NULL, 500000000)`);
    await old.execute(sql`
      INSERT INTO llm_endpoints (id, name, base_url) VALUES
        ('00000000-0000-4000-8000-000000000001', 'Anthropic API', 'https://api.anthropic.example'),
        ('00000000-0000-4000-8000-000000000002', ${"A company gateway whose name is longer than forty characters"}, 'https://gateway.example')`);
    await old.execute(sql`
      INSERT INTO llm_keys (user_id, endpoint_id, kek_version, iv, ciphertext, tag, last4, validated_at) VALUES
        ('alice', '00000000-0000-4000-8000-000000000001', 1, '\\x00', '\\x00', '\\x00', '1234', now()),
        ('bob', '00000000-0000-4000-8000-000000000002', 1, '\\x00', '\\x00', '\\x00', '5678', now())`);
    await old.execute(sql`INSERT INTO threads (id, repo, number, kind) VALUES ('00000000-0000-4000-8000-0000000000aa', 'org-x/repo-a', 1, 'issue')`);
    // Billed to alice, to carol (who has no key any more), and to nobody (before users' keys).
    await old.execute(sql`
      INSERT INTO runs (ticket, thread_id, loop, mode, harness, model, context, limit_micros, payer_id) VALUES
        ('t_1', '00000000-0000-4000-8000-0000000000aa', 1, 'plan', 'claude', 'claude-sonnet-5-5', '{}', 1000000, 'alice'),
        ('t_2', '00000000-0000-4000-8000-0000000000aa', 2, 'plan', 'claude', 'claude-sonnet-5-5', '{}', 1000000, 'carol'),
        ('t_3', '00000000-0000-4000-8000-0000000000aa', 3, 'plan', 'claude', 'claude-sonnet-5-5', '{}', 1000000, NULL)`);
    await old.$client.end();

    const migrated = db();
    await migrate(migrated, { migrationsFolder: MIGRATIONS_FOLDER });
    const keys = z.array(KeyRow).parse(await migrated.execute(sql`SELECT id, user_id, name, is_default, monthly_cap_micros, monthly_token_cap FROM llm_keys ORDER BY user_id`, "objects"));
    expect(keys.map(({ user_id, name, is_default, monthly_cap_micros, monthly_token_cap }) => ({ user_id, name, is_default, monthly_cap_micros, monthly_token_cap }))).toEqual([
      { user_id: "alice", name: "Anthropic API", is_default: true, monthly_cap_micros: 50_000_000, monthly_token_cap: 200_000_000 },
      // No cap stays no cap: the column's default doesn't replace a user's NULL.
      { user_id: "bob", name: "A company gateway whose name is longer t", is_default: true, monthly_cap_micros: null, monthly_token_cap: null },
    ]);
    const runs = z.array(RunRow).parse(await migrated.execute(sql`SELECT payer_id, llm_key_id FROM runs ORDER BY loop`, "objects"));
    expect(runs).toEqual([
      { payer_id: "alice", llm_key_id: keys[0]?.id },
      { payer_id: "carol", llm_key_id: null },
      { payer_id: null, llm_key_id: null },
    ]);
    // Additive: a controller of the previous release still reads the users' caps during the rollout.
    const columns = await migrated.execute(sql`SELECT column_name FROM information_schema.columns WHERE table_name = 'users' AND column_name LIKE 'monthly%' ORDER BY column_name`, "objects");
    expect(columns).toEqual([{ column_name: "monthly_cap_micros" }, { column_name: "monthly_token_cap" }]);
    // One default per user from now on.
    await expect(
      migrated.execute(sql`INSERT INTO llm_keys (user_id, name, is_default, endpoint_id, kek_version, iv, ciphertext, tag, last4, validated_at) VALUES ('alice', 'Work', true, '00000000-0000-4000-8000-000000000001', 1, '\\x00', '\\x00', '\\x00', '0000', now())`),
    ).rejects.toThrow();
    await migrated.$client.end();
  });
});
