import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { bifrostPatch } from "../../src/budget/bifrost-keys.ts";
import { MIGRATIONS_FOLDER } from "../../src/db/db.module.ts";
import { zPricingPatch } from "../../src/generated/bifrost/zod.gen.ts";
import { startPostgres } from "../support/postgres.ts";

/** The migration under test: its seed was hand-written from deploy/bifrost/pricing.json. */
const MIGRATION = "20261202112643_model_catalogs";
/** That file as the migration seeded it: the pinned list has changed since, the migration can't. */
const SEEDED_PRICES = fileURLToPath(new URL("../fixtures/pricing-before-catalogs.json", import.meta.url));

/**
 * What the controller pushed to Bifrost for each model before catalogs (PriceList.fromFile, then
 * patch()): every field of Bifrost's price patch that is a number of at least 0; a free model's
 * zero prices.
 */
function pushedBefore(): ReadonlyMap<string, Readonly<Record<string, number>>> {
  const fields = new Set<string>(zPricingPatch.keyof().options);
  const entries = z.record(z.string(), z.record(z.string(), z.unknown())).parse(JSON.parse(readFileSync(SEEDED_PRICES, "utf8")));
  return new Map(
    Object.entries(entries).map(([model, entry]) => [
      model,
      Object.fromEntries(Object.entries(entry).filter((field): field is [string, number] => fields.has(field[0]) && typeof field[1] === "number" && Number.isFinite(field[1]) && field[1] >= 0)),
    ]),
  );
}

let container: StartedPostgreSqlContainer;
let before = "";
const connect = (): ReturnType<typeof drizzle> => drizzle({ connection: { connectionString: container.getConnectionUri(), max: 1 } });

beforeAll(async () => {
  container = await startPostgres();
  before = mkdtempSync(join(tmpdir(), "macaron-migrations-"));
  for (const entry of readdirSync(MIGRATIONS_FOLDER)) if (entry < MIGRATION) cpSync(join(MIGRATIONS_FOLDER, entry), join(before, entry), { recursive: true });
});
afterAll(async () => {
  rmSync(before, { recursive: true, force: true });
  await container.stop();
});

const ModelRow = z.object({ endpoint_id: z.uuid(), id: z.uuid(), name: z.string(), upstream_id: z.string(), offered: z.boolean(), reads_images: z.boolean() });
const PriceRow = z.object({ name: z.string(), endpoint_id: z.uuid(), source: z.string(), free: z.boolean(), max_run_tokens: z.coerce.number().nullable(), patch: z.record(z.string(), z.number()).nullable() });
const EndpointRow = z.object({ id: z.uuid(), provider: z.string(), default_model_id: z.uuid().nullable(), default_fast_model_id: z.uuid().nullable() });

describe(`migration ${MIGRATION}`, () => {
  it("gives every existing endpoint the pinned list as its catalog, priced exactly as Bifrost was, with the configuration's defaults", async () => {
    const old = connect();
    await migrate(old, { migrationsFolder: before });
    await old.execute(sql`
      INSERT INTO llm_endpoints (id, name, base_url) VALUES
        ('00000000-0000-4000-8000-000000000001', 'EnMaas', 'https://api.enmaas.example'),
        ('00000000-0000-4000-8000-000000000002', 'Anthropic API', 'https://api.anthropic.example')`);
    await old.$client.end();

    const migrated = connect();
    await migrate(migrated, { migrationsFolder: MIGRATIONS_FOLDER });
    const pushed = pushedBefore();
    const endpoints = z.array(EndpointRow).parse(await migrated.execute(sql`SELECT id, provider, default_model_id, default_fast_model_id FROM llm_endpoints ORDER BY id`, "objects"));
    const models = z.array(ModelRow).parse(await migrated.execute(sql`SELECT endpoint_id, id, name, upstream_id, offered, reads_images FROM llm_endpoint_models ORDER BY endpoint_id, name`, "objects"));
    const prices = z
      .array(PriceRow)
      .parse(
        await migrated.execute(
          sql`SELECT m.name, m.endpoint_id, p.source, p.free, p.max_run_tokens, p.patch FROM llm_endpoint_models m JOIN llm_model_prices p ON p.id = m.price_id ORDER BY m.endpoint_id, m.name`,
          "objects",
        ),
      );

    for (const endpoint of endpoints) {
      expect(endpoint.provider).toBe("generic");
      const own = models.filter((model) => model.endpoint_id === endpoint.id);
      expect(own.map((model) => model.name)).toEqual([...pushed.keys()].sort());
      expect(own.every((model) => model.offered && model.upstream_id === model.name)).toBe(true);
      expect(own.find((model) => model.id === endpoint.default_model_id)?.name).toBe("claude-sonnet-5-5");
      expect(own.find((model) => model.id === endpoint.default_fast_model_id)?.name).toBe("claude-haiku-5-5");
      // Bifrost gets the same patch from the catalog as from the pinned list: an old and a new
      // controller running side by side never move each other's price overrides.
      for (const price of prices.filter((row) => row.endpoint_id === endpoint.id)) {
        expect(price.source).toBe("seed");
        const catalogPatch = bifrostPatch(price.free ? { free: true, maxRunTokens: price.max_run_tokens ?? 0 } : { free: false, patch: price.patch ?? {} });
        expect(catalogPatch, price.name).toEqual(pushed.get(price.name));
      }
      expect(prices.filter((row) => row.endpoint_id === endpoint.id)).toHaveLength(pushed.size);
    }
    expect(prices.find((row) => row.name === "rits/deepseek-ai/DeepSeek-V4.1-Flash-1017")).toMatchObject({ free: true, max_run_tokens: 50_000_000, patch: null });
    expect(models.filter((model) => model.name.startsWith("claude-")).every((model) => model.reads_images)).toBe(true);
    await migrated.$client.end();
  });
});
