import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { BackupRequired, connectAndMigrate, type Db, MIGRATIONS_FOLDER } from "../../src/db/db.module.ts";
import { databaseBackups } from "../../src/db/schema.ts";
import { startPostgres } from "../support/postgres.ts";

const NOW = new Date("2026-12-02T12:00:00Z");
const gate = { maxAgeMinutes: 180, now: () => NOW };
/** A release's migration, after every real one: pending once the database has the real schema. */
const NEXT = "29991231000000_next_release";

let container: StartedPostgreSqlContainer;
let db: Db;
let withNext = "";

/** The container's URI for another database of it. */
function databaseUri(name: string): string {
  const uri = new URL(container.getConnectionUri());
  uri.pathname = `/${name}`;
  return uri.toString();
}

beforeAll(async () => {
  container = await startPostgres();
  db = await connectAndMigrate(container.getConnectionUri());
  withNext = mkdtempSync(join(tmpdir(), "macaron-migrations-"));
  cpSync(MIGRATIONS_FOLDER, withNext, { recursive: true });
  mkdirSync(join(withNext, NEXT));
  writeFileSync(join(withNext, NEXT, "migration.sql"), "CREATE TABLE next_release (id integer);");
});
afterAll(async () => {
  rmSync(withNext, { recursive: true, force: true });
  await db.$client.end();
  await container.stop();
});

async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("expected a rejection");
}

describe("connectAndMigrate with a backup gate", () => {
  it("migrates a fresh database without a backup: it has nothing to lose", async () => {
    await db.execute(sql`CREATE DATABASE fresh`);
    const fresh = await connectAndMigrate(databaseUri("fresh"), { gate });
    await fresh.$client.end();
  });

  it("starts without a backup when nothing is pending", async () => {
    const again = await connectAndMigrate(container.getConnectionUri(), { gate });
    await again.$client.end();
  });

  it("refuses pending migrations without a backup, naming them and the command to run", async () => {
    const refused = await rejection(connectAndMigrate(container.getConnectionUri(), { gate, migrationsFolder: withNext }));
    expect(refused).toBeInstanceOf(BackupRequired);
    expect(String(refused)).toContain(NEXT);
    expect(String(refused)).toContain("--from=cronjob/macaron-pg-dump");
    expect(String(refused)).toContain("latest: none");
    // Nothing was applied.
    expect((await db.execute(sql`SELECT to_regclass('public.next_release') IS NULL AS absent`, "objects"))[0]).toEqual({ absent: true });
  });

  it("refuses a backup older than allowed, or of the other database", async () => {
    await db.insert(databaseBackups).values([
      { database: "macaron", file: "macaron-old.dump", bytes: 100, finishedAt: new Date(NOW.getTime() - 181 * 60_000) },
      { database: "bifrost", file: "bifrost-new.dump", bytes: 100, finishedAt: NOW },
    ]);
    expect(String(await rejection(connectAndMigrate(container.getConnectionUri(), { gate, migrationsFolder: withNext })))).toContain("latest: 2026-12-02T08:59:00.000Z");
  });

  it("migrates once the database was dumped recently", async () => {
    await db.insert(databaseBackups).values({ database: "macaron", file: "macaron-new.dump", bytes: 100, finishedAt: new Date(NOW.getTime() - 10 * 60_000) });
    const migrated = await connectAndMigrate(container.getConnectionUri(), { gate, migrationsFolder: withNext });
    await migrated.$client.end();
    expect((await db.execute(sql`SELECT to_regclass('public.next_release') IS NOT NULL AS present`, "objects"))[0]).toEqual({ present: true });
  });

  it("migrates as before without a gate", async () => {
    const ungated = await connectAndMigrate(container.getConnectionUri(), { migrationsFolder: withNext });
    await ungated.$client.end();
  });
});
