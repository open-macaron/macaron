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

/** The migration under test, which makes each key's review model its `review` pick. */
const MIGRATION = "20261210100628_key_mode_models";

let container: StartedPostgreSqlContainer;
let folder = "";
const connect = (): ReturnType<typeof drizzle> => drizzle({ connection: { connectionString: container.getConnectionUri(), max: 1 } });

beforeAll(async () => {
  container = await startPostgres();
  folder = mkdtempSync(join(tmpdir(), "macaron-migrations-"));
  for (const entry of readdirSync(MIGRATIONS_FOLDER)) if (entry < MIGRATION) cpSync(join(MIGRATIONS_FOLDER, entry), join(folder, entry), { recursive: true });
});
afterAll(async () => {
  rmSync(folder, { recursive: true, force: true });
  await container.stop();
});

const Pick = z.object({ key: z.string(), mode: z.string(), model: z.string() });

describe(`migration ${MIGRATION}`, () => {
  it("makes each key's review model its review pick, and keeps the column for the previous release", async () => {
    const first = connect();
    await migrate(first, { migrationsFolder: folder });
    await first.execute(sql`INSERT INTO users (id, name, email, github_id, github_login) VALUES ('alice', 'Alice', 'alice@example.test', 21, 'alice')`);
    await first.execute(sql`INSERT INTO llm_endpoints (id, name, base_url) VALUES ('00000000-0000-4000-8000-000000000001', 'Test endpoint', 'https://api.test.example')`);
    await first.execute(sql`
      INSERT INTO llm_endpoint_models (id, endpoint_id, name, upstream_id, reads_images) VALUES
        ('00000000-0000-4000-8000-0000000000a1', '00000000-0000-4000-8000-000000000001', 'muse-spark', 'muse-spark', true)`);
    await first.execute(sql`
      INSERT INTO llm_keys (user_id, name, is_default, endpoint_id, kek_version, iv, ciphertext, tag, last4, validated_at, review_model_id) VALUES
        ('alice', 'Work', true, '00000000-0000-4000-8000-000000000001', 1, '\\x00', '\\x00', '\\x00', '1234', now(), '00000000-0000-4000-8000-0000000000a1'),
        ('alice', 'Personal', false, '00000000-0000-4000-8000-000000000001', 1, '\\x00', '\\x00', '\\x00', '5678', now(), NULL)`);
    await first.$client.end();

    const migrated = connect();
    await migrate(migrated, { migrationsFolder: MIGRATIONS_FOLDER });
    const picks = z.array(Pick).parse(
      await migrated.execute(
        sql`SELECT k.name AS key, p.mode::text AS mode, m.name AS model FROM llm_key_mode_models p
            JOIN llm_keys k ON k.id = p.key_id JOIN llm_endpoint_models m ON m.id = p.model_id ORDER BY k.name`,
        "objects",
      ),
    );
    expect(picks).toEqual([{ key: "Work", mode: "review", model: "muse-spark" }]);
    const kept = await migrated.execute(sql`SELECT count(*)::int AS n FROM llm_keys WHERE review_model_id IS NOT NULL`, "objects");
    expect(kept).toEqual([{ n: 1 }]);
    await migrated.$client.end();
  });
});
