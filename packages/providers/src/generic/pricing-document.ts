import { MAX_RUN_TOKENS, ModelPrice, type PricingDocument, type PricingEntry } from "@open-macaron/contracts";
import { z } from "zod";
import type { CatalogModel, CatalogResult } from "../provider.ts";

/** macaron's own marks on an entry, and the one capability it reads. */
const Marks = z.object({
  free: z.literal(true).optional(),
  max_run_tokens: z.int().positive().max(MAX_RUN_TOKENS).optional(),
  supports_vision: z.boolean().optional(),
});

/** Fields of an entry that are prices; the controller keeps those Bifrost knows. */
const NOT_PRICES = new Set(["max_run_tokens", "max_tokens", "max_input_tokens", "max_output_tokens", "prompt_cache_min_tokens", "tool_use_system_prompt_tokens"]);

/**
 * The models of a pricing document (Bifrost's price-list format, plus macaron's `free` and
 * `max_run_tokens`). A model is priced when input and output cost more than $0, or free on
 * purpose with a token ceiling and no price at all: a zero price alone is a forgotten one.
 */
export function parsePricingDocument(document: PricingDocument): CatalogResult {
  return { models: Object.entries(document).map(([name, entry]) => model(name, entry)) };
}

function model(name: string, entry: PricingEntry): CatalogModel {
  const marks = Marks.safeParse(entry);
  if (!marks.success) return { name, upstreamId: name, readsImages: false, price: { unpriced: "its free, max_run_tokens or supports_vision isn't valid" } };
  const patch: Record<string, number> = {};
  for (const [field, value] of Object.entries(entry)) {
    if (!NOT_PRICES.has(field) && typeof value === "number" && Number.isFinite(value) && value >= 0) patch[field] = value;
  }
  const readsImages = marks.data.supports_vision === true;
  if (marks.data.free === true) {
    const charged = Object.entries(patch).filter(([, value]) => value > 0);
    if (marks.data.max_run_tokens === undefined) return { name, upstreamId: name, readsImages, price: { unpriced: "free without max_run_tokens: nothing would cap its runs" } };
    if (charged.length > 0) return { name, upstreamId: name, readsImages, price: { unpriced: `free, yet priced (${charged.map(([field]) => field).join(", ")})` } };
    return { name, upstreamId: name, readsImages, price: { free: true, maxRunTokens: marks.data.max_run_tokens } };
  }
  const price = ModelPrice.safeParse({ free: false, patch });
  return { name, upstreamId: name, readsImages, price: price.success ? price.data : { unpriced: "input and output must cost more than $0, or the model be marked free with max_run_tokens" } };
}
