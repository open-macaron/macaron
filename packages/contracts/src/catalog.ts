import { z } from "zod";

// Model catalogs per LLM endpoint: which models it offers, at which prices. Shared by the
// controller (which stores and enforces them), the providers (which read them from an upload or a
// feed) and the web app's admin pages.

const Timestamp = z.iso.datetime({ offset: true });

/** How macaron talks to an endpoint: its key check and where its models and prices come from. */
export const ProviderId = z.enum(["generic", "openrouter"]);
export type ProviderId = z.infer<typeof ProviderId>;

/**
 * A model name as runs send it and the endpoint knows it. It reaches Bifrost's model lists, where
 * `*` and `regex:` are patterns, and the harness's command line, so the characters are few.
 */
export const ModelName = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._:/[\]~-]*$/, "letters, digits and . _ : / [ ] ~ - only")
  .refine((name) => !name.toLowerCase().startsWith("regex:"), "a name can't start with regex:");
export type ModelName = z.infer<typeof ModelName>;

/** A sanity bound on a free model's token ceiling, not a spend decision. */
export const MAX_RUN_TOKENS = 1_000_000_000;

/**
 * A paid model's prices, by Bifrost's price-patch field names (`input_cost_per_token`…), in USD.
 * The controller keeps only the fields Bifrost knows; input and output must be priced.
 */
export const PricePatch = z
  .record(z.string().regex(/^[a-z0-9_]{1,80}$/), z.number().nonnegative())
  .refine((patch) => (patch["input_cost_per_token"] ?? 0) > 0 && (patch["output_cost_per_token"] ?? 0) > 0, "input and output must be priced above $0");
export type PricePatch = z.infer<typeof PricePatch>;

/** What a model costs: priced per token, or free on purpose and capped by tokens per run. */
export const ModelPrice = z.discriminatedUnion("free", [
  z.object({ free: z.literal(false), patch: PricePatch }),
  z.object({ free: z.literal(true), maxRunTokens: z.int().positive().max(MAX_RUN_TOKENS) }),
]);
export type ModelPrice = z.infer<typeof ModelPrice>;

/** Where a price came from: the migration's seed, an admin's upload, or the provider's feed. */
export const PriceSource = z.enum(["seed", "upload", "feed"]);
export type PriceSource = z.infer<typeof PriceSource>;

/** One model of an endpoint's catalog. */
export const EndpointModel = z.object({
  id: z.uuid(),
  /** What runs send, and Bifrost lists and prices. */
  name: ModelName,
  /** What the endpoint itself calls it; the name unless the gateway maps one to the other. */
  upstreamId: z.string().min(1).max(200),
  label: z.string().nullable(),
  /** Runs that look at screenshots need one that does. */
  readsImages: z.boolean(),
  /** An administrator offers it to the endpoint's users. */
  offered: z.boolean(),
  /** Null when its source gives it no usable price: runs refuse it. */
  price: ModelPrice.nullable(),
  /** Where its current price came from, and when; null with the price. */
  priced: z.object({ source: PriceSource, at: Timestamp }).nullable(),
  isDefault: z.boolean(),
  isDefaultFast: z.boolean(),
});
export type EndpointModel = z.infer<typeof EndpointModel>;

export const EndpointModels = z.object({ models: z.array(EndpointModel) });
export type EndpointModels = z.infer<typeof EndpointModels>;

/**
 * One entry of a pricing document: Bifrost's (and LiteLLM's) price-list format, plus macaron's
 * `free` and `max_run_tokens` for a model served at no charge. Any field is allowed: the provider
 * reads the prices and marks it knows, and leaves a model with an invalid mark unpriced.
 */
export const PricingEntry = z.record(z.string(), z.unknown());
export type PricingEntry = z.infer<typeof PricingEntry>;

/** A pricing document as an administrator uploads it, keyed by model name (`pricing.json`). */
export const PricingDocument = z.record(ModelName, PricingEntry).refine((document) => Object.keys(document).length > 0, "the document names no model");
export type PricingDocument = z.infer<typeof PricingDocument>;

/** What an upload or a sync changed, and what it couldn't use. */
export const CatalogReport = z.object({
  added: z.array(z.string()),
  repriced: z.array(z.string()),
  /** Models it left without a price, each with the reason: runs refuse them. */
  unpriced: z.array(z.object({ name: z.string(), reason: z.string() })),
});
export type CatalogReport = z.infer<typeof CatalogReport>;

export const UploadPricing = z.object({ pricing: PricingDocument });
export type UploadPricing = z.infer<typeof UploadPricing>;

/** The models an endpoint's users may pick; the defaults must be among them. */
export const SetOfferedModels = z.object({ modelIds: z.array(z.uuid()).max(500) });
export type SetOfferedModels = z.infer<typeof SetOfferedModels>;

/** The models runs use when a key picks none. */
export const SetEndpointDefaults = z.object({ modelId: z.uuid(), fastModelId: z.uuid() });
export type SetEndpointDefaults = z.infer<typeof SetEndpointDefaults>;
