import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import { type CatalogReport, type EndpointModel, ModelName, ModelPrice, type OfferedModel, type PricingDocument, type PriceSource, type ProviderId, type SetEndpointDefaults } from "@open-macaron/contracts";
import { type CatalogResult, FetchFailed } from "@open-macaron/providers";
import { and, asc, eq, inArray } from "drizzle-orm";
import type { Actor } from "../accounts/invitations.service.ts";
import { FieldRefused } from "../common/errors.ts";
import type { Db } from "../db/db.module.ts";
import { adminAudit, llmEndpointModels, llmEndpoints, llmModelPrices } from "../db/schema.ts";
import { zPricingPatch } from "../generated/bifrost/zod.gen.ts";
import { ProviderRegistry, unsupported } from "./provider-registry.ts";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type ModelRow = typeof llmEndpointModels.$inferSelect;
type PriceRow = typeof llmModelPrices.$inferSelect;

/** The price fields Bifrost bills by: anything else in a patch would be ignored, or refused, by it. */
const PRICE_FIELDS: ReadonlySet<string> = new Set(zPricingPatch.keyof().options);

/** A stored price as the contracts describe it. */
export function toModelPrice(row: Pick<PriceRow, "free" | "maxRunTokens" | "patch">): ModelPrice {
  return ModelPrice.parse(row.free ? { free: true, maxRunTokens: row.maxRunTokens } : { free: false, patch: row.patch });
}

function samePrice(a: ModelPrice, b: ModelPrice): boolean {
  const canonical = (price: ModelPrice): string => JSON.stringify(price.free ? price : { free: false, patch: Object.fromEntries(Object.entries(price.patch).sort(([x], [y]) => x.localeCompare(y))) });
  return canonical(a) === canonical(b);
}

/**
 * The lowest input and output price a feed may set, in USD per token ($0.01 per million tokens):
 * below it, a budget in dollars would bound nothing.
 */
export const FEED_PRICE_FLOOR = 1e-8;

/**
 * What the catalog keeps of a provider's price: Bifrost's fields only, checked again. A feed's
 * price must be above the floor, and a feed never makes a model free (the database refuses it too).
 */
export function billable(price: CatalogResult["models"][number]["price"], source: Exclude<PriceSource, "seed">): ModelPrice | { readonly unpriced: string } {
  if ("unpriced" in price) return price;
  if (price.free) return source === "feed" ? { unpriced: "a provider's feed can't make a model free" } : price;
  const kept = ModelPrice.safeParse({ free: false, patch: Object.fromEntries(Object.entries(price.patch).filter(([field]) => PRICE_FIELDS.has(field))) });
  if (!kept.success || kept.data.free) return { unpriced: "input and output must cost more than $0" };
  const { input_cost_per_token: input = 0, output_cost_per_token: output = 0 } = kept.data.patch;
  if (source === "feed" && (input < FEED_PRICE_FLOOR || output < FEED_PRICE_FLOOR)) return { unpriced: "its input or output price is below $0.01 per million tokens" };
  return kept.data;
}

/**
 * Each endpoint's models and their prices: the only source of the names and prices runs use.
 * Providers say what an endpoint offers (an upload, a feed); this service stores it, keeps every
 * price a model had, and decides what is usable. Administrators' changes are audited.
 */
@Injectable()
export class ModelCatalogService {
  constructor(
    @InjectDrizzle() private readonly db: Db,
    private readonly registry: ProviderRegistry,
  ) {}

  /** The endpoint's models, by name, with their current prices. */
  async listModels(endpointId: string): Promise<EndpointModel[]> {
    const [endpoint] = await this.db.select().from(llmEndpoints).where(eq(llmEndpoints.id, endpointId));
    if (endpoint === undefined) throw new FieldRefused("id", "This endpoint doesn't exist.");
    const rows = await this.db
      .select({ model: llmEndpointModels, price: llmModelPrices })
      .from(llmEndpointModels)
      .leftJoin(llmModelPrices, eq(llmModelPrices.id, llmEndpointModels.priceId))
      .where(eq(llmEndpointModels.endpointId, endpointId))
      .orderBy(asc(llmEndpointModels.name));
    return rows.map(({ model, price }) => ({
      id: model.id,
      name: ModelName.parse(model.name),
      upstreamId: model.upstreamId,
      label: model.label,
      readsImages: model.readsImages,
      offered: model.offered,
      price: price === null ? null : toModelPrice(price),
      priced: price === null ? null : { source: price.source, at: price.at.toISOString() },
      isDefault: endpoint.defaultModelId === model.id,
      isDefaultFast: endpoint.defaultFastModelId === model.id,
    }));
  }

  /** What a pricing document says, as the endpoint's provider reads it; refused for providers priced otherwise. */
  parseUpload(provider: ProviderId, document: PricingDocument): CatalogResult {
    const source = this.registry.provider(provider)?.catalog;
    if (source === undefined) throw new FieldRefused("pricing", `This endpoint can't be priced: ${unsupported(provider)}.`);
    if (source.kind !== "upload") throw new FieldRefused("pricing", "This endpoint's prices come from its provider, not from an upload.");
    return source.parse(document);
  }

  /**
   * Refreshes an endpoint's catalog from its provider's feed: new models stay unoffered until an
   * administrator offers them; a price change is a new price row, applied to the next runs.
   * `by` is the administrator who asked, undefined for the daily sync.
   */
  async sync(endpointId: string, by: Actor | undefined): Promise<CatalogReport> {
    const [endpoint] = await this.db.select().from(llmEndpoints).where(eq(llmEndpoints.id, endpointId));
    if (endpoint === undefined) throw new FieldRefused("id", "This endpoint doesn't exist.");
    const result = await this.fetchFeed(endpoint);
    return this.db.transaction((tx) => this.store(tx, endpoint.id, result, { source: "feed", by }));
  }

  /** The feed of an endpoint's provider, fetched with no database connection held; refused for endpoints priced by upload. */
  async fetchFeed(endpoint: { readonly provider: ProviderId; readonly baseUrl: string }): Promise<CatalogResult> {
    if (this.registry.provider(endpoint.provider) === undefined) throw new FieldRefused("id", `This endpoint can't be synced: ${unsupported(endpoint.provider)}.`);
    let result: CatalogResult | undefined;
    try {
      result = await this.registry.fetchCatalog(endpoint);
    } catch (error) {
      if (error instanceof FetchFailed) throw new FieldRefused("id", `The provider's catalog couldn't be read: ${error.reason}.`);
      throw error;
    }
    if (result === undefined) throw new FieldRefused("id", "This endpoint's prices come from uploads, not from its provider.");
    return result;
  }

  /** Replaces a generic endpoint's catalog with a pricing document: models it no longer names lose their price. */
  async uploadPricing(endpointId: string, document: PricingDocument, by: Actor): Promise<CatalogReport> {
    const [endpoint] = await this.db.select({ id: llmEndpoints.id, provider: llmEndpoints.provider }).from(llmEndpoints).where(eq(llmEndpoints.id, endpointId));
    if (endpoint === undefined) throw new FieldRefused("id", "This endpoint doesn't exist.");
    const result = this.parseUpload(endpoint.provider, document);
    return this.db.transaction((tx) => this.store(tx, endpoint.id, result, { source: "upload", by }));
  }

  /**
   * Stores what a provider says of an endpoint's models, in the caller's transaction: new models
   * (offered when an administrator uploaded them), a new price row for each changed price, and no
   * price for a model it couldn't price or no longer lists. Runs refuse a model without a price.
   */
  async store(tx: Tx, endpointId: string, result: CatalogResult, options: { readonly source: Exclude<PriceSource, "seed">; readonly by: Actor | undefined }): Promise<CatalogReport> {
    const [endpoint] = await tx.select().from(llmEndpoints).where(eq(llmEndpoints.id, endpointId)).for("update");
    if (endpoint === undefined) throw new FieldRefused("id", "This endpoint doesn't exist.");
    const aliases = this.registry.gateway(endpoint.provider)?.aliases ?? false;
    const existing = await tx
      .select({ model: llmEndpointModels, price: llmModelPrices })
      .from(llmEndpointModels)
      .leftJoin(llmModelPrices, eq(llmModelPrices.id, llmEndpointModels.priceId))
      .where(eq(llmEndpointModels.endpointId, endpointId));
    const byName = new Map(existing.map((row) => [row.model.name, row]));
    const report: { added: string[]; repriced: string[]; unpriced: { name: string; reason: string }[] } = { added: [], repriced: [], unpriced: [] };
    const listed = new Set<string>();

    for (const offer of result.models) {
      const name = ModelName.safeParse(offer.name);
      if (!name.success || (!aliases && offer.name !== offer.upstreamId)) {
        report.unpriced.push({ name: offer.name, reason: "its name can't be used by runs" });
        continue;
      }
      listed.add(name.data);
      const price = billable(offer.price, options.source);
      const current = byName.get(name.data);
      let model: ModelRow;
      if (current === undefined) {
        const [inserted] = await tx
          .insert(llmEndpointModels)
          .values({ endpointId, name: name.data, upstreamId: offer.upstreamId, label: offer.label ?? null, readsImages: offer.readsImages, offered: options.source === "upload" && !("unpriced" in price) })
          .returning();
        if (inserted === undefined) throw new Error("the model wasn't stored");
        model = inserted;
        report.added.push(name.data);
      } else {
        model = current.model;
        if (model.upstreamId !== offer.upstreamId || model.readsImages !== offer.readsImages || model.label !== (offer.label ?? null)) {
          await tx.update(llmEndpointModels).set({ upstreamId: offer.upstreamId, readsImages: offer.readsImages, label: offer.label ?? null }).where(eq(llmEndpointModels.id, model.id));
        }
      }
      if ("unpriced" in price) {
        // A model without a usable price is never offered: an administrator offers it again once it has one.
        if (model.priceId !== null || model.offered) await tx.update(llmEndpointModels).set({ priceId: null, offered: false }).where(eq(llmEndpointModels.id, model.id));
        report.unpriced.push({ name: name.data, reason: price.unpriced });
        continue;
      }
      const before = current?.price ?? null;
      if (before !== null && current?.model.priceId === before.id && samePrice(toModelPrice(before), price)) continue;
      const [stored] = await tx
        .insert(llmModelPrices)
        .values({ modelId: model.id, source: options.source, setBy: options.by?.id ?? null, ...(price.free ? { free: true, maxRunTokens: price.maxRunTokens } : { free: false, patch: price.patch }) })
        .returning({ id: llmModelPrices.id });
      if (stored === undefined) throw new Error("the price wasn't stored");
      await tx.update(llmEndpointModels).set({ priceId: stored.id }).where(eq(llmEndpointModels.id, model.id));
      if (current !== undefined) report.repriced.push(name.data);
    }

    for (const { model } of existing) {
      if (listed.has(model.name) || model.priceId === null) continue;
      await tx.update(llmEndpointModels).set({ priceId: null, offered: false }).where(eq(llmEndpointModels.id, model.id));
      report.unpriced.push({ name: model.name, reason: options.source === "upload" ? "not in the uploaded document" : "no longer in the provider's catalog" });
    }
    if (options.by !== undefined) {
      await tx.insert(adminAudit).values({ actorId: options.by.id, action: `endpoint.${options.source === "upload" ? "pricing" : "sync"}`, target: `endpoint:${endpointId}`, details: report });
    }
    return report;
  }

  /** The models an endpoint's users may pick: priced ones, its defaults among them. */
  async setOffered(endpointId: string, modelIds: readonly string[], by: Actor): Promise<EndpointModel[]> {
    await this.db.transaction(async (tx) => {
      const [endpoint] = await tx.select().from(llmEndpoints).where(eq(llmEndpoints.id, endpointId)).for("update");
      if (endpoint === undefined) throw new FieldRefused("id", "This endpoint doesn't exist.");
      const models = await tx
        .select({ id: llmEndpointModels.id, name: llmEndpointModels.name, offered: llmEndpointModels.offered, priceId: llmEndpointModels.priceId })
        .from(llmEndpointModels)
        .where(eq(llmEndpointModels.endpointId, endpointId));
      const wanted = new Set(modelIds);
      if ([...wanted].some((id) => !models.some((model) => model.id === id))) throw new FieldRefused("modelIds", "Choose among this endpoint's models.");
      const unpriced = models.filter((model) => wanted.has(model.id) && model.priceId === null).map((model) => model.name);
      if (unpriced.length > 0) throw new FieldRefused("modelIds", `${unpriced.join(", ")} can't be offered: it has no usable price.`);
      for (const id of [endpoint.defaultModelId, endpoint.defaultFastModelId]) {
        if (id !== null && !wanted.has(id)) throw new FieldRefused("modelIds", "The default models must stay offered: choose other defaults first.");
      }
      await tx.update(llmEndpointModels).set({ offered: false }).where(eq(llmEndpointModels.endpointId, endpointId));
      if (wanted.size > 0) await tx.update(llmEndpointModels).set({ offered: true }).where(and(eq(llmEndpointModels.endpointId, endpointId), inArray(llmEndpointModels.id, [...wanted])));
      const names = (offered: (model: (typeof models)[number]) => boolean): string[] => models.filter(offered).map((model) => model.name).sort();
      await tx.insert(adminAudit).values({
        actorId: by.id,
        action: "endpoint.offered",
        target: `endpoint:${endpointId}`,
        details: { before: names((model) => model.offered), after: names((model) => wanted.has(model.id)) },
      });
    });
    return this.listModels(endpointId);
  }

  /** The models runs use when a key picks none: offered, and priced. */
  async setDefaults(endpointId: string, defaults: SetEndpointDefaults, by: Actor): Promise<EndpointModel[]> {
    await this.db.transaction(async (tx) => {
      const [endpoint] = await tx.select().from(llmEndpoints).where(eq(llmEndpoints.id, endpointId)).for("update");
      if (endpoint === undefined) throw new FieldRefused("id", "This endpoint doesn't exist.");
      const models = await tx.select().from(llmEndpointModels).where(and(eq(llmEndpointModels.endpointId, endpointId), inArray(llmEndpointModels.id, [defaults.modelId, defaults.fastModelId])));
      for (const field of ["modelId", "fastModelId"] as const) {
        const model = models.find((candidate) => candidate.id === defaults[field]);
        if (model === undefined) throw new FieldRefused(field, "Choose one of this endpoint's models.");
        if (!model.offered || model.priceId === null) throw new FieldRefused(field, `${model.name} must be offered and priced to be a default.`);
      }
      await tx.update(llmEndpoints).set({ defaultModelId: defaults.modelId, defaultFastModelId: defaults.fastModelId }).where(eq(llmEndpoints.id, endpointId));
      await tx.insert(adminAudit).values({
        actorId: by.id,
        action: "endpoint.defaults",
        target: `endpoint:${endpointId}`,
        details: { before: { model: endpoint.defaultModelId, fast: endpoint.defaultFastModelId }, after: { model: defaults.modelId, fast: defaults.fastModelId } },
      });
    });
    return this.listModels(endpointId);
  }

  /** What an endpoint offers its users: offered, priced models, by name, its defaults flagged. */
  async offered(endpointId: string): Promise<OfferedModel[]> {
    return (await this.listModels(endpointId)).flatMap((model) =>
      model.offered && model.price !== null ? [{ id: model.id, name: model.name, label: model.label, readsImages: model.readsImages, isDefault: model.isDefault, isDefaultFast: model.isDefaultFast, free: model.price.free }] : [],
    );
  }
}
