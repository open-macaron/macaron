import { Inject, Injectable, Logger } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { type AddLlmKey, type LlmKey, type LlmKeyEvents, MAX_LLM_KEYS, Mode, type MyLlmKeys, type KeyModelPicks, type OfferedModel, type ProviderId, type ReplaceLlmKey, type SavedLlmKey, type SetKeyTarget, type UpdateLlmKey } from "@open-macaron/contracts";
import { and, asc, count, desc, eq, gte, inArray, lt, ne, or, sql } from "drizzle-orm";
import type { Gateway, KeyCheck } from "@open-macaron/providers";
import { keyDeletedMeanwhile, MonthlyCapService } from "../accounts/monthly-cap.service.ts";
import { type EndpointRef, unsupported } from "../catalog/provider-registry.ts";
import type { SessionUser } from "../accounts/sessions.service.ts";
import { Clock } from "../common/clock.ts";
import { decodeCursor, encodeCursor } from "../common/cursor.ts";
import { describeError, FieldRefused, FreshSessionRequired, KeyStorageUnavailable, TooManyAttempts } from "../common/errors.ts";
import type { Upstream } from "../budget/run-keys.ts";
import { toMicros } from "../common/money.ts";
import type { Db } from "../db/db.module.ts";
import { llmEndpoints, llmKeyEvents, llmKeyModeModels, llmKeys, llmKeyTargets, runs, threads } from "../db/schema.ts";
import { RESOLVE } from "../endpoints/endpoints.service.ts";
import { publicHostRefusal, type Resolve } from "../endpoints/public-address.ts";
import { KeyRing, keyAad } from "./key-ring.ts";

/** The key ring, or undefined when this deployment has no LLM_KEK_DIR. */
export const KEY_RING = Symbol("KEY_RING");

/** Saving or deleting a key needs a sign-in this recent (better-auth's `freshAge`). */
export const FRESH_SESSION_MS = 10 * 60_000;
/** Attempts to save a key, per user and hour, whatever their outcome. */
export const SAVE_ATTEMPTS_PER_HOUR = 5;
const HOUR_MS = 3_600_000;

/** A key's model picks, as fields of `KeyModelPicks`; a mode's is `modes.<mode>`. */
function pickedModels(picks: KeyModelPicks): readonly { readonly field: string; readonly id: string | null }[] {
  return [
    { field: "modelId", id: picks.modelId },
    { field: "fastModelId", id: picks.fastModelId },
    ...Mode.options.map((mode) => ({ field: `modes.${mode}`, id: picks.modes[mode] ?? null })),
  ];
}

/** At most this many organisations and repositories per user name another key than their default. */
export const MAX_KEY_TARGETS = 200;

type KeyRow = typeof llmKeys.$inferSelect;
type EndpointRow = typeof llmEndpoints.$inferSelect;

/** A key as the launcher picks it for a run, before it is unsealed. */
export interface ChosenKey {
  readonly id: string;
  readonly name: string;
  /** The endpoint it pays on: where the run's models and prices come from. */
  readonly endpointId: string;
}

/** Checks a key with its endpoint, as the endpoint's provider does (ProviderRegistry.checkKey). */
export type KeyChecker = (endpoint: EndpointRef, key: string) => Promise<KeyCheck>;
export const KEY_CHECK = Symbol("KEY_CHECK");
/** The models an endpoint offers its users (ModelCatalogService.offered). */
export type OfferedModels = (endpointId: string) => Promise<OfferedModel[]>;
export const OFFERED_MODELS = Symbol("OFFERED_MODELS");
/** How the gateway reaches an endpoint of each provider (ProviderRegistry.gateway); undefined when unsupported. */
export const GATEWAYS = Symbol("GATEWAYS");

/** The organisation of a repository (`owner/name`, any case), and both as targets name them. */
export function targetsOf(repo: string): { readonly repo: string; readonly org: string } {
  const slug = repo.toLowerCase();
  const slash = slug.indexOf("/");
  if (slash <= 0) throw new Error(`not a repository: ${repo}`);
  return { repo: slug, org: slug.slice(0, slash) };
}

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

/**
 * Serialises changes to one user's keys and targets across controller replicas, until the
 * transaction ends: the checks on their number, names and default then hold. Row locks can't, as
 * a user's first key has no row to lock.
 */
async function lockKeysOf(tx: Tx, userId: string): Promise<void> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`macaron/llm-keys/${userId}`}, 0))`);
}

/**
 * Users' own LLM keys: sealed at rest (KeyRing), write-only through the API, checked against their
 * endpoint before they are stored. Each change is an event in the user's key history. The plaintext
 * exists only in the request that saves it; nothing here logs or returns it. A user may save several
 * keys: their default pays for every repository their targets don't give another key.
 */
@Injectable()
export class LlmKeysService {
  private readonly logger = new Logger(LlmKeysService.name);

  constructor(
    @InjectDrizzle() private readonly db: Db,
    @Inject(KEY_RING) private readonly ring: KeyRing | undefined,
    @Inject(KEY_CHECK) private readonly checkKey: KeyChecker,
    @Inject(RESOLVE) private readonly resolve: Resolve,
    @Inject(OFFERED_MODELS) private readonly offeredModels: OfferedModels,
    @Inject(GATEWAYS) private readonly gateways: (provider: ProviderId) => Gateway | undefined,
    private readonly caps: MonthlyCapService,
    private readonly clock: Clock,
  ) {}

  async mine(user: SessionUser): Promise<MyLlmKeys> {
    const rows = await this.db
      .select({ key: llmKeys, endpoint: llmEndpoints })
      .from(llmKeys)
      .innerJoin(llmEndpoints, eq(llmEndpoints.id, llmKeys.endpointId))
      .where(eq(llmKeys.userId, user.id))
      .orderBy(desc(llmKeys.isDefault), asc(llmKeys.name));
    const endpoints = await this.db
      .select({ id: llmEndpoints.id, name: llmEndpoints.name, provider: llmEndpoints.provider, baseUrl: llmEndpoints.baseUrl, pricingNote: llmEndpoints.pricingNote })
      .from(llmEndpoints)
      .where(eq(llmEndpoints.enabled, true))
      .orderBy(llmEndpoints.createdAt);
    return {
      keys: await this.views(user.id, rows),
      endpoints: await Promise.all(endpoints.map(async (endpoint) => ({ ...endpoint, models: await this.offeredModels(endpoint.id) }))),
      storage: this.ring !== undefined,
      maxKeys: MAX_LLM_KEYS,
      freshUntil: new Date(user.signedInAt.getTime() + FRESH_SESSION_MS).toISOString(),
    };
  }

  /** Users with a save under way in this process: one at a time each. */
  private readonly saving = new Set<string>();

  /** Checks a new key against its endpoint, then seals and stores it; the user's first becomes their default. */
  async add(user: SessionUser, input: AddLlmKey): Promise<SavedLlmKey> {
    return this.oneSaveAtATime(user, async (ring) => {
      const keys = await this.db.select({ name: llmKeys.name }).from(llmKeys).where(eq(llmKeys.userId, user.id));
      if (keys.length >= MAX_LLM_KEYS) throw new FieldRefused("name", `You have ${String(MAX_LLM_KEYS)} keys already: delete one first.`);
      if (keys.some((key) => key.name === input.name)) throw new FieldRefused("name", "You have a key with this name already.");
      const checked = await this.check(user, input.endpointId, input.key, input.name, undefined);
      const now = this.clock.now();
      const sealed = ring.seal(input.key, keyAad(user.id, checked.endpoint.id));
      const stored = await this.db.transaction(async (tx) => {
        await lockKeysOf(tx, user.id);
        // Checked again under the lock: another replica may have saved one meanwhile.
        const existing = await tx.select({ name: llmKeys.name, isDefault: llmKeys.isDefault }).from(llmKeys).where(eq(llmKeys.userId, user.id));
        if (existing.length >= MAX_LLM_KEYS) throw new FieldRefused("name", `You have ${String(MAX_LLM_KEYS)} keys already: delete one first.`);
        if (existing.some((key) => key.name === input.name)) throw new FieldRefused("name", "You have a key with this name already.");
        // A key saved while the user has no default becomes it: their first, or one after they deleted the default.
        const [row] = await tx
          .insert(llmKeys)
          .values({ userId: user.id, name: input.name, isDefault: !existing.some((key) => key.isDefault), endpointId: checked.endpoint.id, ...sealed, last4: checked.last4, status: "valid", validatedAt: now, updatedAt: now })
          .returning();
        if (row === undefined) throw new Error("the key wasn't stored");
        await tx.insert(llmKeyEvents).values({ userId: user.id, kind: "created", keyId: row.id, keyName: row.name, endpointId: checked.endpoint.id, last4: checked.last4, at: now });
        return row;
      });
      this.logger.log(`@${user.githubLogin} saved a key for ${checked.endpoint.name}`);
      return { key: await this.view(user.id, stored, checked.endpoint), missingModels: checked.missingModels };
    });
  }

  /**
   * Checks a new secret for a saved key with its endpoint, then seals it in its place: its name,
   * targets, picks and caps stay. A key is for one endpoint, as its sealing is: another endpoint
   * is another key.
   */
  async replace(user: SessionUser, keyId: string, input: ReplaceLlmKey): Promise<SavedLlmKey> {
    return this.oneSaveAtATime(user, async (ring) => {
      const current = await this.owned(user.id, keyId);
      const checked = await this.check(user, current.endpointId, input.key, current.name, keyId);
      const now = this.clock.now();
      const sealed = ring.seal(input.key, keyAad(user.id, checked.endpoint.id));
      const stored = await this.db.transaction(async (tx) => {
        const [previous] = await tx.select({ last4: llmKeys.last4 }).from(llmKeys).where(and(eq(llmKeys.id, keyId), eq(llmKeys.userId, user.id))).for("update");
        if (previous === undefined) throw new FieldRefused("id", "This key doesn't exist.");
        const [row] = await tx
          .update(llmKeys)
          .set({ ...sealed, last4: checked.last4, status: "valid", validatedAt: now, updatedAt: now })
          .where(eq(llmKeys.id, keyId))
          .returning();
        if (row === undefined) throw new Error("the key wasn't stored");
        await tx.insert(llmKeyEvents).values({
          userId: user.id,
          kind: "replaced",
          keyId,
          keyName: row.name,
          endpointId: checked.endpoint.id,
          last4: checked.last4,
          detail: `replaces the key ending in ${previous.last4}`,
          at: now,
        });
        return row;
      });
      this.logger.log(`@${user.githubLogin} replaced a key for ${checked.endpoint.name}`);
      return { key: await this.view(user.id, stored, checked.endpoint), missingModels: checked.missingModels };
    });
  }

  /**
   * One save at a time per user, so the hourly count holds; with several controller replicas, each
   * could let one more attempt through.
   */
  private async oneSaveAtATime(user: SessionUser, save: (ring: KeyRing) => Promise<SavedLlmKey>): Promise<SavedLlmKey> {
    const ring = this.ring;
    if (ring === undefined) throw new KeyStorageUnavailable("LLM_KEK_DIR is not configured");
    this.requireFresh(user);
    if (this.saving.has(user.id)) throw new TooManyAttempts(`@${user.githubLogin} is already saving a key`);
    this.saving.add(user.id);
    try {
      return await save(ring);
    } finally {
      this.saving.delete(user.id);
    }
  }

  /**
   * Counts the attempt, then checks the key with its endpoint. No database connection is held during
   * the check (up to 10 s): a user can't tie up the pool. A refusal is in the history.
   */
  private async check(user: SessionUser, endpointId: string, key: string, keyName: string, keyId: string | undefined): Promise<{ readonly endpoint: EndpointRow; readonly last4: string; readonly missingModels: string[] }> {
    const now = this.clock.now();
    const since = new Date(now.getTime() - HOUR_MS);
    const [attempts] = await this.db
      .select({ n: count() })
      .from(llmKeyEvents)
      .where(and(eq(llmKeyEvents.userId, user.id), gte(llmKeyEvents.at, since), inArray(llmKeyEvents.kind, ["created", "replaced", "rejected", "unreachable"])));
    if ((attempts?.n ?? 0) >= SAVE_ATTEMPTS_PER_HOUR) throw new TooManyAttempts(`@${user.githubLogin} tried ${String(SAVE_ATTEMPTS_PER_HOUR)} keys within an hour`);

    const [endpoint] = await this.db.select().from(llmEndpoints).where(eq(llmEndpoints.id, endpointId));
    if (endpoint?.enabled !== true) throw new FieldRefused("endpointId", "Choose one of the endpoints in the list.");
    // Approved on public addresses; checked again for a clear answer, and by the probe's own connection.
    const hostRefusal = await publicHostRefusal(endpoint.baseUrl, this.resolve);
    if (hostRefusal !== undefined) throw new FieldRefused("endpointId", `This endpoint can't be used now: ${hostRefusal}.`);

    const last4 = key.slice(-4);
    const result = await this.checkKey(endpoint, key);
    if (result.outcome !== "accepted") {
      const rejected = result.outcome === "rejected";
      const detail = rejected ? `HTTP ${String(result.status)}` : result.reason;
      await this.db.insert(llmKeyEvents).values({ userId: user.id, kind: result.outcome, keyId, keyName, endpointId: endpoint.id, last4, detail, at: now });
      this.logger.log(`@${user.githubLogin}'s key for ${endpoint.name} not saved: ${result.outcome} (${detail})`);
      throw new FieldRefused(
        "key",
        rejected ? `${endpoint.name} refused this key (HTTP ${String(result.status)}). Check it, and that it's meant for this endpoint.` : `${endpoint.name} couldn't check this key: ${result.reason}. Try again in a moment.`,
      );
    }
    // An endpoint that doesn't list models per key (OpenRouter) lets a key use all of them.
    const listed = result.models === undefined ? undefined : new Set(result.models);
    return { endpoint, last4, missingModels: listed === undefined ? [] : (await this.offeredModels(endpoint.id)).map((model) => model.name).filter((model) => !listed.has(model)) };
  }

  /** Renames a key, makes it the default, or changes its monthly caps. */
  async update(user: SessionUser, keyId: string, input: UpdateLlmKey): Promise<LlmKey> {
    const now = this.clock.now();
    await this.db.transaction(async (tx) => {
      await lockKeysOf(tx, user.id);
      const keys = await tx.select({ id: llmKeys.id, name: llmKeys.name, endpointId: llmKeys.endpointId }).from(llmKeys).where(eq(llmKeys.userId, user.id));
      const key = keys.find((candidate) => candidate.id === keyId);
      if (key === undefined) throw new FieldRefused("id", "This key doesn't exist.");
      if (input.name !== undefined && keys.some((candidate) => candidate.id !== keyId && candidate.name === input.name)) throw new FieldRefused("name", "You have a key with this name already.");
      if (input.picks !== undefined) {
        // Among what its endpoint offers at a price; the database also keeps them on its endpoint.
        const offered = new Set((await this.offeredModels(key.endpointId)).map((model) => model.id));
        for (const { field, id } of pickedModels(input.picks)) {
          if (id !== null && !offered.has(id)) throw new FieldRefused(field, "Pick one of the models this key's endpoint offers.");
        }
      }
      // The old default first: one default per user, enforced by a unique index.
      if (input.isDefault === true) await tx.update(llmKeys).set({ isDefault: false, updatedAt: now }).where(and(eq(llmKeys.userId, user.id), ne(llmKeys.id, keyId), eq(llmKeys.isDefault, true)));
      await tx
        .update(llmKeys)
        .set({
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.isDefault === undefined ? {} : { isDefault: true }),
          ...(input.monthlyCapUsd === undefined ? {} : { monthlyCapMicros: input.monthlyCapUsd === null ? null : toMicros(input.monthlyCapUsd) }),
          ...(input.monthlyTokenCap === undefined ? {} : { monthlyTokenCap: input.monthlyTokenCap }),
          ...(input.picks === undefined ? {} : { modelId: input.picks.modelId, fastModelId: input.picks.fastModelId }),
          updatedAt: now,
        })
        .where(eq(llmKeys.id, keyId));
      if (input.picks !== undefined) {
        const { modes } = input.picks;
        const rows = Mode.options.flatMap((mode) => {
          const modelId = modes[mode];
          return modelId === undefined ? [] : [{ keyId, endpointId: key.endpointId, mode, modelId }];
        });
        await tx.delete(llmKeyModeModels).where(eq(llmKeyModeModels.keyId, keyId));
        if (rows.length > 0) await tx.insert(llmKeyModeModels).values(rows);
      }
    });
    const [row] = await this.db.select({ key: llmKeys, endpoint: llmEndpoints }).from(llmKeys).innerJoin(llmEndpoints, eq(llmEndpoints.id, llmKeys.endpointId)).where(eq(llmKeys.id, keyId));
    if (row === undefined) throw new FieldRefused("id", "This key doesn't exist.");
    return this.view(user.id, row.key, row.endpoint);
  }

  /**
   * Deletes one of the user's keys: its ciphertext leaves the database; its history stays. The
   * organisations and repositories it paid for fall back to the default key; deleting the default
   * leaves none, so runs on them are refused until another key is made the default.
   */
  async remove(user: SessionUser, keyId: string): Promise<void> {
    this.requireFresh(user);
    await this.db.transaction(async (tx) => {
      await lockKeysOf(tx, user.id);
      const targets = await tx
        .select({ target: llmKeyTargets.target })
        .from(llmKeyTargets)
        .where(and(eq(llmKeyTargets.userId, user.id), eq(llmKeyTargets.keyId, keyId)))
        .orderBy(asc(llmKeyTargets.target));
      const [deleted] = await tx
        .delete(llmKeys)
        .where(and(eq(llmKeys.id, keyId), eq(llmKeys.userId, user.id)))
        .returning({ name: llmKeys.name, isDefault: llmKeys.isDefault, endpointId: llmKeys.endpointId, last4: llmKeys.last4 });
      if (deleted === undefined) throw new FieldRefused("id", "This key doesn't exist.");
      const details = [deleted.isDefault ? "it was the default key" : undefined, targets.length === 0 ? undefined : `${targets.map(({ target }) => target).join(", ")} fall back to the default key`].filter((detail) => detail !== undefined);
      await tx.insert(llmKeyEvents).values({
        userId: user.id,
        kind: "deleted",
        keyId,
        keyName: deleted.name,
        endpointId: deleted.endpointId,
        last4: deleted.last4,
        detail: details.length === 0 ? null : details.join("; "),
        at: this.clock.now(),
      });
    });
  }

  /** Runs on an organisation or repository are billed to `keyId` from now on, instead of the default key. */
  async setTarget(user: SessionUser, input: SetKeyTarget): Promise<void> {
    await this.db.transaction(async (tx) => {
      await lockKeysOf(tx, user.id);
      const [key] = await tx.select({ id: llmKeys.id }).from(llmKeys).where(and(eq(llmKeys.id, input.keyId), eq(llmKeys.userId, user.id)));
      if (key === undefined) throw new FieldRefused("keyId", "Choose one of your keys.");
      const [targets] = await tx.select({ n: count() }).from(llmKeyTargets).where(and(eq(llmKeyTargets.userId, user.id), ne(llmKeyTargets.target, input.target)));
      if ((targets?.n ?? 0) >= MAX_KEY_TARGETS) throw new FieldRefused("target", `You name ${String(MAX_KEY_TARGETS)} organisations and repositories already: remove one first.`);
      await tx
        .insert(llmKeyTargets)
        .values({ userId: user.id, target: input.target, keyId: input.keyId })
        .onConflictDoUpdate({ target: [llmKeyTargets.userId, llmKeyTargets.target], set: { keyId: input.keyId } });
    });
  }

  /** Runs on `target` go back to the default key. */
  async removeTarget(user: SessionUser, target: string): Promise<void> {
    await this.db.delete(llmKeyTargets).where(and(eq(llmKeyTargets.userId, user.id), eq(llmKeyTargets.target, target)));
  }

  /**
   * The key a run on `repo` is billed to, or why there is none, in words for the thread (`settings`
   * is the key page's address): the key naming the repository, else the one naming its
   * organisation, else the payer's default. Nothing is unsealed here: `upstreamFor` does, last.
   */
  async keyFor(userId: string, repo: string, settings: string): Promise<{ readonly key: ChosenKey } | { readonly refusal: string }> {
    const { repo: slug, org } = targetsOf(repo);
    const named = await this.db
      .select({ target: llmKeyTargets.target, id: llmKeys.id, name: llmKeys.name, endpointId: llmKeys.endpointId })
      .from(llmKeyTargets)
      .innerJoin(llmKeys, eq(llmKeys.id, llmKeyTargets.keyId))
      .where(and(eq(llmKeyTargets.userId, userId), inArray(llmKeyTargets.target, [slug, org])));
    const chosen = named.find((row) => row.target === slug) ?? named.find((row) => row.target === org);
    if (chosen !== undefined) return { key: { id: chosen.id, name: chosen.name, endpointId: chosen.endpointId } };
    const keys = await this.db.select({ id: llmKeys.id, name: llmKeys.name, isDefault: llmKeys.isDefault, endpointId: llmKeys.endpointId }).from(llmKeys).where(eq(llmKeys.userId, userId));
    const fallback = keys.find((key) => key.isDefault);
    if (fallback !== undefined) return { key: { id: fallback.id, name: fallback.name, endpointId: fallback.endpointId } };
    if (keys.length === 0) return { refusal: `the bot runs on the LLM key of whoever asks, and there's none saved for this account: save one on macaron (${settings})` };
    return { refusal: `this account has no default LLM key, and none of its keys is set for ${repo}: make one the default, or set one for ${repo} (${settings})` };
  }

  /**
   * The endpoint and secret of the key a run is about to start on, or why it can't, in words for
   * the thread. The key is checked with its endpoint first: one it now refuses is marked rejected
   * rather than given to a runner. The only other place a key is unsealed is the rotation.
   */
  async upstreamFor(userId: string, chosen: ChosenKey, settings: string): Promise<{ readonly upstream: Upstream & { readonly last4: string } } | { readonly refusal: string }> {
    const [row] = await this.db
      .select({ key: llmKeys, endpoint: llmEndpoints })
      .from(llmKeys)
      .innerJoin(llmEndpoints, eq(llmEndpoints.id, llmKeys.endpointId))
      .where(and(eq(llmKeys.id, chosen.id), eq(llmKeys.userId, userId)));
    const named = `this account's LLM key "${chosen.name}"`;
    if (row === undefined) return { refusal: keyDeletedMeanwhile(settings) };
    const { key, endpoint } = row;
    if (!endpoint.enabled) return { refusal: `${named} is for ${endpoint.name}, which an administrator disabled: save a key for another endpoint (${settings})` };
    const gateway = this.gateways(endpoint.provider);
    if (gateway === undefined) return { refusal: `${named} is for ${endpoint.name}: ${unsupported(endpoint.provider)}` };
    if (key.status === "rejected") return { refusal: `${endpoint.name} refused ${named}: save it again, or another one (${settings})` };
    const ring = this.ring;
    if (ring?.has(key.kekVersion) !== true) return { refusal: `${named} can't be read on this deployment: save it again (${settings})` };
    let plain: string;
    try {
      plain = ring.open(key, keyAad(userId, endpoint.id));
    } catch (error: unknown) {
      this.logger.error(`the sealed key ${key.id} of user ${userId} doesn't open: ${describeError(error)}`);
      return { refusal: `${named} can't be read: save it again (${settings})` };
    }
    const result = await this.checkKey(endpoint, plain);
    const now = this.clock.now();
    if (result.outcome === "rejected") {
      await this.db.transaction(async (tx) => {
        await tx.update(llmKeys).set({ status: "rejected", updatedAt: now }).where(eq(llmKeys.id, key.id));
        await tx.insert(llmKeyEvents).values({ userId, kind: "rejected", keyId: key.id, keyName: key.name, endpointId: endpoint.id, last4: key.last4, detail: `HTTP ${String(result.status)} before a run`, at: now });
      });
      return { refusal: `${endpoint.name} refused ${named} (HTTP ${String(result.status)}): save a valid one (${settings})` };
    }
    if (result.outcome === "unreachable") return { refusal: `${endpoint.name} couldn't be reached to check ${named} (${result.reason}): try again in a moment` };
    await this.db.update(llmKeys).set({ validatedAt: now }).where(eq(llmKeys.id, key.id));
    return { upstream: { endpointId: endpoint.id, baseUrl: endpoint.baseUrl, key: plain, gateway, last4: key.last4 } };
  }

  /** The key's history: `runId` was started on it. */
  async recordUse(userId: string, runId: string, key: ChosenKey, upstream: { readonly endpointId: string; readonly last4: string }): Promise<void> {
    await this.db.insert(llmKeyEvents).values({ userId, kind: "used", keyId: key.id, keyName: key.name, endpointId: upstream.endpointId, runId, last4: upstream.last4, at: this.clock.now() });
  }

  private async owned(userId: string, keyId: string): Promise<KeyRow> {
    const [row] = await this.db.select().from(llmKeys).where(and(eq(llmKeys.id, keyId), eq(llmKeys.userId, userId)));
    if (row === undefined) throw new FieldRefused("id", "This key doesn't exist.");
    return row;
  }

  private async view(userId: string, key: KeyRow, endpoint: EndpointRow): Promise<LlmKey> {
    const [view] = await this.views(userId, [{ key, endpoint }]);
    if (view === undefined) throw new Error("no view of the key");
    return view;
  }

  /** The user's keys as they see them: a query for their targets, one for their mode picks and three for their month, whatever their number. */
  private async views(userId: string, rows: readonly { readonly key: KeyRow; readonly endpoint: EndpointRow }[]): Promise<LlmKey[]> {
    const keyIds = rows.map(({ key }) => key.id);
    const [targets, months, modePicks] = await Promise.all([
      this.db.select({ keyId: llmKeyTargets.keyId, target: llmKeyTargets.target }).from(llmKeyTargets).where(eq(llmKeyTargets.userId, userId)).orderBy(asc(llmKeyTargets.target)),
      this.caps.months(rows.map(({ key }) => key)),
      keyIds.length === 0 ? [] : this.db.select().from(llmKeyModeModels).where(inArray(llmKeyModeModels.keyId, keyIds)),
    ]);
    return rows.map(({ key, endpoint }) => {
      const month = months.get(key.id);
      if (month === undefined) throw new Error(`no month for key ${key.id}`);
      return {
        id: key.id,
        name: key.name,
        isDefault: key.isDefault,
        endpoint: { id: endpoint.id, name: endpoint.name, baseUrl: endpoint.baseUrl, pricingNote: endpoint.pricingNote, enabled: endpoint.enabled },
        last4: key.last4,
        status: key.status,
        targets: targets.filter((target) => target.keyId === key.id).map(({ target }) => target),
        month,
        picks: {
          modelId: key.modelId,
          fastModelId: key.fastModelId,
          modes: Object.fromEntries(modePicks.filter((pick) => pick.keyId === key.id).map((pick) => [pick.mode, pick.modelId])),
        },
        validatedAt: key.validatedAt.toISOString(),
        createdAt: key.createdAt.toISOString(),
        updatedAt: key.updatedAt.toISOString(),
      };
    });
  }

  /** The key's history, newest first. */
  async events(userId: string, limit: number, before: string | undefined): Promise<LlmKeyEvents> {
    const cursor = before === undefined ? undefined : decodeCursor(before);
    const mine = eq(llmKeyEvents.userId, userId);
    const after = cursor === undefined ? undefined : or(lt(llmKeyEvents.at, cursor.at), and(eq(llmKeyEvents.at, cursor.at), lt(llmKeyEvents.id, cursor.id)));
    const rows = await this.db
      .select({ event: llmKeyEvents, endpointName: llmEndpoints.name, repo: threads.repo, number: threads.number, kind: threads.kind })
      .from(llmKeyEvents)
      .leftJoin(llmEndpoints, eq(llmEndpoints.id, llmKeyEvents.endpointId))
      .leftJoin(runs, eq(runs.id, llmKeyEvents.runId))
      .leftJoin(threads, eq(threads.id, runs.threadId))
      .where(after === undefined ? mine : and(mine, after))
      .orderBy(desc(llmKeyEvents.at), desc(llmKeyEvents.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      events: page.map(({ event, endpointName, repo, number, kind }) => ({
        id: event.id,
        kind: event.kind,
        at: event.at.toISOString(),
        keyName: event.keyName,
        endpointName,
        last4: event.last4,
        thread: repo === null || number === null || kind === null ? null : { repo, number, kind },
        detail: event.detail,
      })),
      nextCursor: rows.length > limit && last !== undefined ? encodeCursor(last.event.at, last.event.id) : null,
    };
  }

  private requireFresh(user: SessionUser): void {
    if (this.clock.now().getTime() - user.signedInAt.getTime() > FRESH_SESSION_MS) throw new FreshSessionRequired(`@${user.githubLogin} signed in over 10 minutes ago`);
  }
}
