import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import type { Harness, Mode, RunContext, Ticket } from "@open-macaron/contracts";
import { and, count, eq, gte, inArray, isNotNull, isNull, like, sql } from "drizzle-orm";
import type { MintedKey } from "../budget/budget.service.ts";
import { TicketAlreadyRedeemed, TicketRejected } from "../common/errors.ts";
import type { Route } from "../routing/routes.ts";
import type { UsdMicros } from "../common/money.ts";
import type { Db } from "../db/db.module.ts";
import { effects, ledger, runModels, runs, threads } from "../db/schema.ts";

/** Whom a ledger row's money is counted against. */
export interface LedgerAttribution {
  readonly repo: string;
  /** The org file's login. */
  readonly org: string;
}

export type ThreadRecord = typeof threads.$inferSelect;
export type RunRecord = typeof runs.$inferSelect;
export type RunStatus = RunRecord["status"];

export const ACTIVE_STATUSES: readonly RunStatus[] = ["pending", "dispatched", "running"];

export interface NewRun {
  readonly threadId: string;
  readonly ticket: Ticket;
  readonly mode: Mode;
  readonly harness: Harness;
  readonly model: string;
  readonly fastModel: string;
  readonly context: RunContext;
  readonly route: Route;
  readonly limitMicros: UsdMicros;
  /** The run's token ceiling, when its key could use a free model. */
  readonly tokenLimit?: number | undefined;
  readonly triggerGithubId: number | null;
  /** The account billed for the run. */
  readonly payerId: string;
  /** The payer's key it is billed to, whose caps it counts against; null only in tests that need no key. */
  readonly llmKeyId: string | null;
  /** The catalog model and price each role is minted with (run_models); none in tests that need no catalog. */
  readonly models?: readonly { readonly role: "model" | "fast" | "review"; readonly modelId: string; readonly priceId: string }[];
}

/** What a key was billed and used over a month, and what its runs in progress hold back. */
export interface KeySpend {
  readonly spent: UsdMicros;
  readonly reserved: UsdMicros;
  readonly tokensUsed: number;
  readonly tokensReserved: number;
}

export interface Redemption {
  readonly key: string;
  readonly run: RunRecord;
}

/** Thrown by redeem() while the dispatch response (and thus the run id) isn't recorded yet. */
export class RunNotBoundYet extends Error {
  constructor() {
    super("run is not bound to a workflow run yet");
    this.name = "RunNotBoundYet";
  }
}

const sumMicros = sql<number>`coalesce(sum(${ledger.usdMicros}), 0)`.mapWith(Number);

@Injectable()
export class RunsRepository {
  constructor(@InjectDrizzle() private readonly db: Db) {}

  async thread(repo: string, number: number, kind: ThreadRecord["kind"]): Promise<ThreadRecord> {
    const [created] = await this.db.insert(threads).values({ repo, number, kind }).onConflictDoNothing().returning();
    if (created !== undefined) return created;
    const [existing] = await this.db.select().from(threads).where(and(eq(threads.repo, repo), eq(threads.number, number)));
    if (existing === undefined) throw new Error(`thread ${repo}#${String(number)} vanished`);
    return existing;
  }

  async threadById(id: string): Promise<ThreadRecord> {
    const [thread] = await this.db.select().from(threads).where(eq(threads.id, id));
    if (thread === undefined) throw new Error(`unknown thread ${id}`);
    return thread;
  }

  /** The thread an upstream PR belongs to (the bot's own PRs), if any. */
  async threadByPull(repo: string, prNumber: number): Promise<ThreadRecord | undefined> {
    const [thread] = await this.db.select().from(threads).where(and(eq(threads.repo, repo), eq(threads.prNumber, prNumber)));
    return thread;
  }

  async updateThread(id: string, patch: Partial<Pick<ThreadRecord, "branch" | "prNumber" | "statusCommentId" | "prStatusCommentId">>): Promise<void> {
    await this.db.update(threads).set(patch).where(eq(threads.id, id));
  }

  /** Creates the run as the thread's next loop, atomically. */
  async createRun(run: NewRun): Promise<RunRecord> {
    return this.db.transaction(async (tx) => {
      const [thread] = await tx
        .update(threads)
        .set({ loops: sql`${threads.loops} + 1` })
        .where(eq(threads.id, run.threadId))
        .returning({ loops: threads.loops });
      if (thread === undefined) throw new Error(`unknown thread ${run.threadId}`);
      // Explicit columns: a caller passing a wider object must never write extra fields.
      const [created] = await tx
        .insert(runs)
        .values({
          threadId: run.threadId,
          ticket: run.ticket,
          mode: run.mode,
          harness: run.harness,
          model: run.model,
          fastModel: run.fastModel,
          context: run.context,
          route: run.route,
          limitMicros: run.limitMicros,
          tokenLimit: run.tokenLimit ?? null,
          triggerGithubId: run.triggerGithubId,
          payerId: run.payerId,
          llmKeyId: run.llmKeyId,
          loop: thread.loops,
        })
        .returning();
      if (created === undefined) throw new Error("run insert returned nothing");
      if (run.models !== undefined && run.models.length > 0) await tx.insert(runModels).values(run.models.map((model) => ({ runId: created.id, ...model })));
      return created;
    });
  }

  async attachKey(runId: string, key: MintedKey): Promise<void> {
    await this.db.update(runs).set({ keyHash: key.hash, keySecret: key.key }).where(eq(runs.id, runId));
  }

  async markDispatched(runId: string, ghRunId: number): Promise<void> {
    await this.db.update(runs).set({ status: "dispatched", ghRunId }).where(eq(runs.id, runId));
  }

  /**
   * Hands out the run's key exactly once, and only to the workflow run it was dispatched as.
   * The key is wiped from the database in the same transaction.
   */
  async redeem(ticket: Ticket, ghRunId: number, now: Date): Promise<Redemption> {
    return this.db.transaction(async (tx) => {
      const [run] = await tx.select().from(runs).where(eq(runs.ticket, ticket)).for("update");
      if (run === undefined) throw new TicketRejected("unknown ticket");
      if (run.redeemedAt !== null) throw new TicketAlreadyRedeemed("ticket already redeemed");
      if (run.ghRunId === null) throw new RunNotBoundYet();
      if (run.ghRunId !== ghRunId) throw new TicketRejected("ticket belongs to another workflow run");
      if (run.status !== "dispatched" || run.keySecret === null) throw new TicketRejected(`run is ${run.status}`);
      const [updated] = await tx
        .update(runs)
        .set({ status: "running", redeemedAt: now, keySecret: null })
        .where(eq(runs.id, run.id))
        .returning();
      if (updated === undefined) throw new Error("redeem update returned nothing");
      return { key: run.keySecret, run: updated };
    });
  }

  async byGhRunId(ghRunId: number): Promise<RunRecord | undefined> {
    const [run] = await this.db.select().from(runs).where(eq(runs.ghRunId, ghRunId));
    return run;
  }

  async byId(id: string): Promise<RunRecord> {
    const [run] = await this.db.select().from(runs).where(eq(runs.id, id));
    if (run === undefined) throw new Error(`unknown run ${id}`);
    return run;
  }

  /** Runs whose cost is not in the ledger yet (running, or finished and awaiting settlement). */
  async unsettled(): Promise<RunRecord[]> {
    return this.db.select().from(runs).where(isNull(runs.settledAt));
  }

  async active(): Promise<RunRecord[]> {
    return this.db.select().from(runs).where(inArray(runs.status, [...ACTIVE_STATUSES]));
  }

  /** Closes a run exactly once: false if it was already finished (webhook and reconcile racing). */
  async finish(runId: string, outcome: { status: "completed" | "failed" | "aborted"; failure: string | null }, now: Date): Promise<boolean> {
    const [closed] = await this.db
      .update(runs)
      .set({ status: outcome.status, failure: outcome.failure, finishedAt: now, keySecret: null })
      .where(and(eq(runs.id, runId), isNull(runs.finishedAt)))
      .returning({ id: runs.id });
    return closed !== undefined;
  }

  /** Records the run's final cost, once, in the run and in the append-only ledger. */
  async settle(runId: string, costMicros: UsdMicros, attribution: LedgerAttribution, now: Date, tokensUsed: number | null = null): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const [settled] = await tx
        .update(runs)
        .set({ costMicros, tokensUsed, settledAt: now })
        .where(and(eq(runs.id, runId), isNull(runs.settledAt)))
        .returning({ id: runs.id });
      if (settled === undefined) return false;
      await tx.insert(ledger).values({ kind: "run", runId, usdMicros: costMicros, ...attribution });
      return true;
    });
  }

  async recordRouterSpend(attribution: LedgerAttribution, usdMicros: UsdMicros): Promise<void> {
    await this.db.insert(ledger).values({ kind: "router", runId: null, ...attribution, usdMicros });
  }

  async spentOnThread(threadId: string): Promise<UsdMicros> {
    const [row] = await this.db
      .select({ total: sumMicros })
      .from(ledger)
      .innerJoin(runs, eq(ledger.runId, runs.id))
      .where(eq(runs.threadId, threadId));
    return row?.total ?? 0;
  }

  async spentOnRepoSince(repo: string, since: Date): Promise<UsdMicros> {
    const [row] = await this.db.select({ total: sumMicros }).from(ledger).where(and(eq(ledger.repo, repo), gte(ledger.at, since)));
    return row?.total ?? 0;
  }


  /**
   * What each of the LLM keys `keyIds` was billed since `since` (settled runs), the limits of its
   * runs not settled yet, the tokens of its settled runs on free models (those with a token
   * ceiling) and the ceilings of those not settled yet. Three queries, whatever the number of keys.
   */
  async monthByKeys(keyIds: readonly string[], since: Date): Promise<ReadonlyMap<string, KeySpend>> {
    const spend = new Map(keyIds.map((id): [string, KeySpend] => [id, { spent: 0, reserved: 0, tokensUsed: 0, tokensReserved: 0 }]));
    if (keyIds.length === 0) return spend;
    const total = (column: typeof runs.limitMicros | typeof runs.tokenLimit) => sql<number>`coalesce(sum(${column}), 0)`.mapWith(Number);
    const [spent, reserved, tokens] = await Promise.all([
      this.db
        .select({ keyId: runs.llmKeyId, spent: sumMicros })
        .from(ledger)
        .innerJoin(runs, eq(ledger.runId, runs.id))
        .where(and(inArray(runs.llmKeyId, [...keyIds]), gte(ledger.at, since)))
        .groupBy(runs.llmKeyId),
      this.db
        .select({ keyId: runs.llmKeyId, reserved: total(runs.limitMicros), tokensReserved: total(runs.tokenLimit) })
        .from(runs)
        .where(and(inArray(runs.llmKeyId, [...keyIds]), isNull(runs.settledAt)))
        .groupBy(runs.llmKeyId),
      this.db
        .select({ keyId: runs.llmKeyId, tokensUsed: total(runs.tokensUsed) })
        .from(runs)
        .where(and(inArray(runs.llmKeyId, [...keyIds]), isNotNull(runs.tokenLimit), gte(runs.settledAt, since)))
        .groupBy(runs.llmKeyId),
    ]);
    const update = (keyId: string | null, change: Partial<KeySpend>): void => {
      const current = keyId === null ? undefined : spend.get(keyId);
      if (keyId !== null && current !== undefined) spend.set(keyId, { ...current, ...change });
    };
    for (const row of spent) update(row.keyId, { spent: row.spent });
    for (const row of reserved) update(row.keyId, { reserved: row.reserved, tokensReserved: row.tokensReserved });
    for (const row of tokens) update(row.keyId, { tokensUsed: row.tokensUsed });
    return spend;
  }

  /** Limits of runs whose cost isn't settled yet: counted against caps so parallel runs can't overshoot. */
  async reservedMicros(filter: { repo?: string; threadId?: string }): Promise<UsdMicros> {
    const where = and(
      isNull(runs.settledAt),
      filter.repo === undefined ? undefined : eq(threads.repo, filter.repo),
      filter.threadId === undefined ? undefined : eq(runs.threadId, filter.threadId),
    );
    const [row] = await this.db
      .select({ total: sql<number>`coalesce(sum(${runs.limitMicros}), 0)`.mapWith(Number) })
      .from(runs)
      .innerJoin(threads, eq(runs.threadId, threads.id))
      .where(where);
    return row?.total ?? 0;
  }

  async activeCount(): Promise<number> {
    const [row] = await this.db.select({ n: count() }).from(runs).where(inArray(runs.status, [...ACTIVE_STATUSES]));
    return row?.n ?? 0;
  }

  /** Loops already run on a thread, with their cost, for the cost table and the agent's context. */
  async loops(threadId: string): Promise<RunRecord[]> {
    return this.db.select().from(runs).where(eq(runs.threadId, threadId)).orderBy(runs.loop);
  }

  /**
   * At-most-once external side effect. Claims (thread, loop, kind) first; if the claim exists the
   * effect already happened (or is happening) and `perform` is skipped.
   */
  async once<T extends number | string | null>(threadId: string, loop: number, kind: string, perform: () => Promise<T>): Promise<T | undefined> {
    const [claimed] = await this.db.insert(effects).values({ threadId, loop, kind }).onConflictDoNothing().returning({ id: effects.id });
    if (claimed === undefined) return undefined;
    const outcome = await perform();
    await this.db
      .update(effects)
      .set({ externalId: outcome === null ? null : String(outcome) })
      .where(eq(effects.id, claimed.id));
    return outcome;
  }

  async effect(threadId: string, loop: number, kind: string): Promise<string | null | undefined> {
    const [row] = await this.db
      .select({ externalId: effects.externalId })
      .from(effects)
      .where(and(eq(effects.threadId, threadId), eq(effects.loop, loop), eq(effects.kind, kind)));
    return row === undefined ? undefined : row.externalId;
  }

  /** Moves the given effects from one loop to another, e.g. a request's 👀 to the run that answers it. */
  async moveEffects(threadId: string, fromLoop: number, toLoop: number, kinds: readonly string[]): Promise<void> {
    if (kinds.length === 0) return;
    await this.db
      .update(effects)
      .set({ loop: toLoop })
      .where(and(eq(effects.threadId, threadId), eq(effects.loop, fromLoop), inArray(effects.kind, [...kinds])));
  }

  /** The loop's recorded effects whose kind starts with `prefix` (a fixed string, no wildcards). */
  async effectsWithPrefix(threadId: string, loop: number, prefix: string): Promise<{ kind: string; externalId: string | null }[]> {
    return this.db
      .select({ kind: effects.kind, externalId: effects.externalId })
      .from(effects)
      .where(and(eq(effects.threadId, threadId), eq(effects.loop, loop), like(effects.kind, `${prefix}%`)));
  }
}
