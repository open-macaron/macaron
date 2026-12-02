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

/** The catalogs' migration, which seeds endpoints, then the one under test, which copies users' picks onto keys. */
const CATALOGS = "20261202112643_model_catalogs";
const MIGRATION = "20261202112711_key_model_picks";

let container: StartedPostgreSqlContainer;
const folders = new Map<string, string>();
const connect = (): ReturnType<typeof drizzle> => drizzle({ connection: { connectionString: container.getConnectionUri(), max: 1 } });

/** The migrations before `name`, in a folder of their own. */
function before(name: string): string {
  const folder = mkdtempSync(join(tmpdir(), "macaron-migrations-"));
  for (const entry of readdirSync(MIGRATIONS_FOLDER)) if (entry < name) cpSync(join(MIGRATIONS_FOLDER, entry), join(folder, entry), { recursive: true });
  folders.set(name, folder);
  return folder;
}

beforeAll(async () => {
  container = await startPostgres();
});
afterAll(async () => {
  for (const folder of folders.values()) rmSync(folder, { recursive: true, force: true });
  await container.stop();
});

const Picks = z.object({ name: z.string(), model: z.string().nullable(), fast: z.string().nullable(), review: z.string().nullable() });

describe(`migration ${MIGRATION}`, () => {
  it("copies each user's picks onto their keys where the key's endpoint offers the model at a price, and leaves the rest blank", async () => {
    // Before catalogs: an endpoint, a user with picks, two keys.
    const first = connect();
    await migrate(first, { migrationsFolder: before(CATALOGS) });
    await first.execute(sql`INSERT INTO llm_endpoints (id, name, base_url) VALUES ('00000000-0000-4000-8000-000000000001', 'EnMaas', 'https://api.enmaas.example')`);
    await first.execute(sql`
      INSERT INTO users (id, name, email, github_id, github_login, model_preferences) VALUES
        ('alice', 'Alice', 'alice@example.test', 21, 'alice', '{"model": "claude-opus-5-5", "fastModel": "claude-haiku-5-5", "reviewModel": "retired-model"}'),
        ('bob', 'Bob', 'bob@example.test', 22, 'bob', NULL)`);
    await first.execute(sql`
      INSERT INTO llm_keys (user_id, name, is_default, endpoint_id, kek_version, iv, ciphertext, tag, last4, validated_at) VALUES
        ('alice', 'Work', true, '00000000-0000-4000-8000-000000000001', 1, '\\x00', '\\x00', '\\x00', '1234', now()),
        ('bob', 'Personal', true, '00000000-0000-4000-8000-000000000001', 1, '\\x00', '\\x00', '\\x00', '5678', now())`);
    await first.$client.end();

    // The catalogs, seeded from the pinned list.
    const seeded = connect();
    await migrate(seeded, { migrationsFolder: before(MIGRATION) });
    await seeded.$client.end();

    const migrated = connect();
    await migrate(migrated, { migrationsFolder: MIGRATIONS_FOLDER });
    const picks = z.array(Picks).parse(
      await migrated.execute(
        sql`SELECT k.name, m.name AS model, f.name AS fast, r.name AS review FROM llm_keys k
            LEFT JOIN llm_endpoint_models m ON m.id = k.model_id
            LEFT JOIN llm_endpoint_models f ON f.id = k.fast_model_id
            LEFT JOIN llm_endpoint_models r ON r.id = k.review_model_id
            ORDER BY k.name`,
        "objects",
      ),
    );
    expect(picks).toEqual([
      { name: "Personal", model: null, fast: null, review: null },
      // The review model is in no catalog: blank, the key's model checks rules.
      { name: "Work", model: "claude-opus-5-5", fast: "claude-haiku-5-5", review: null },
    ]);
    // The users' picks stay, unused, for a previous release during the rollout.
    const kept = await migrated.execute(sql`SELECT model_preferences->>'model' AS model FROM users WHERE id = 'alice'`, "objects");
    expect(kept).toEqual([{ model: "claude-opus-5-5" }]);
    await migrated.$client.end();
  });
});
