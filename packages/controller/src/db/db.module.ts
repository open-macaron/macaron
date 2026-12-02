import { join } from "node:path";
import { Global, Logger, Module } from "@nestjs/common";
import { DrizzleModule } from "@nestjs/drizzle";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pRetry from "p-retry";
import type { Pool, PoolClient } from "pg";
import { z } from "zod";
import { APP_ENV, type AppEnv } from "../config/env.ts";

/** The application's database handle. Inject with `@InjectDrizzle()`. */
export type Db = NodePgDatabase & { readonly $client: Pool };

/** Shipped next to dist/ in the image: packages/controller/drizzle. */
export const MIGRATIONS_FOLDER = join(import.meta.dirname, "..", "..", "drizzle");

/** Serialises migrations when several instances start at once. */
const MIGRATION_LOCK = 7_207_000;

/** The migrations of a release would run on a database that has no recent backup. */
export class BackupRequired extends Error {
  override readonly name = "BackupRequired";
}

/** Production's rule: a release migrates only a database dumped within `maxAgeMinutes`. */
export interface BackupGate {
  readonly maxAgeMinutes: number;
  readonly now: () => Date;
}

/**
 * Creates the database and brings its schema up to date before anything can inject it.
 * Migrations are additive (DEPLOYMENT.md), so an instance still running the previous version
 * keeps working while a new one migrates. With a `gate`, a database that already has a schema is
 * migrated only after a recent backup: without one this throws, the new instance never becomes
 * ready, and the previous one keeps serving.
 */
export async function connectAndMigrate(databaseUrl: string, options: { readonly gate?: BackupGate; readonly migrationsFolder?: string } = {}): Promise<Db> {
  const { gate, migrationsFolder = MIGRATIONS_FOLDER } = options;
  const logger = new Logger("Database");
  const db = drizzle({ connection: { connectionString: databaseUrl, max: 10, idleTimeoutMillis: 30_000 } });
  const client = await firstConnection(db.$client, logger);
  try {
    await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK]);
    if (gate !== undefined) await requireBackup(client, gate, migrationsFolder, logger);
    await migrate(db, { migrationsFolder });
    logger.log("schema up to date");
  } catch (error: unknown) {
    // Nothing will use this pool: close it rather than leave its connections to the server.
    await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK]).catch(() => undefined);
    client.release();
    await db.$client.end().catch(() => undefined);
    throw error;
  }
  await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK]).catch(() => undefined);
  client.release();
  return db;
}

const AppliedRow = z.object({ name: z.string().nullable() });
const LatestBackup = z.object({ finished_at: z.date().nullable() });

/**
 * Throws BackupRequired when migrations are pending on a database that has a schema already and
 * no backup newer than the gate allows. Pending means as Drizzle decides: by name. A fresh
 * database has nothing to lose.
 */
async function requireBackup(client: PoolClient, gate: BackupGate, migrationsFolder: string, logger: Logger): Promise<void> {
  const exists = async (table: string): Promise<boolean> => {
    const { rows } = await client.query<Record<string, unknown>>("SELECT to_regclass($1) IS NOT NULL AS present", [table]);
    return z.object({ present: z.boolean() }).parse(rows[0]).present;
  };
  if (!(await exists("drizzle.__drizzle_migrations"))) return;
  const applied = z.array(AppliedRow).parse((await client.query("SELECT name FROM drizzle.__drizzle_migrations")).rows);
  if (applied.length === 0) return;
  const names = new Set(applied.flatMap(({ name }) => (name === null ? [] : [name])));
  const pending = readMigrationFiles({ migrationsFolder }).filter((migration) => !names.has(migration.name)).map((migration) => migration.name);
  if (pending.length === 0) return;
  const latest = (await exists("public.database_backups"))
    ? LatestBackup.parse((await client.query("SELECT max(finished_at) AS finished_at FROM database_backups WHERE database = 'macaron'")).rows[0]).finished_at
    : null;
  const oldest = new Date(gate.now().getTime() - gate.maxAgeMinutes * 60_000);
  if (latest !== null && latest >= oldest) {
    logger.log(`migrating ${pending.join(", ")} after the backup of ${latest.toISOString()}`);
    return;
  }
  throw new BackupRequired(
    `${String(pending.length)} migration(s) to apply (${pending.join(", ")}) and no backup of the database within ${String(gate.maxAgeMinutes)} minutes ` +
      `(latest: ${latest?.toISOString() ?? "none"}): take one with \`oc create job macaron-pg-dump-$(date -u +%Y%m%d%H%M%S) --from=cronjob/macaron-pg-dump\`; this pod starts once it has completed`,
  );
}

/** Postgres may still be starting (same pod, container restarts): retry for up to a minute. */
function firstConnection(pool: Pool, logger: Logger): Promise<PoolClient> {
  return pRetry(() => pool.connect(), {
    retries: Number.POSITIVE_INFINITY,
    maxRetryTime: 60_000,
    minTimeout: 250,
    maxTimeout: 5_000,
    onFailedAttempt: ({ attemptNumber }) => {
      logger.warn(`database not reachable yet (attempt ${String(attemptNumber)}), retrying`);
    },
  });
}

@Global()
@Module({
  imports: [
    DrizzleModule.forRootAsync({
      inject: [APP_ENV],
      useFactory: async (env: AppEnv) => ({
        db: await connectAndMigrate(
          env.DATABASE_URL,
          env.MIGRATION_BACKUP_MAX_AGE_MINUTES === undefined ? {} : { gate: { maxAgeMinutes: env.MIGRATION_BACKUP_MAX_AGE_MINUTES, now: () => new Date() } },
        ),
      }),
    }),
  ],
  exports: [DrizzleModule],
})
export class DbModule {}
