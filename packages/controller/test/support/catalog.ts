import { PricingDocument } from "@open-macaron/contracts";
import { FetchFailed, type HttpGet, PROVIDERS } from "@open-macaron/providers";
import { ModelCatalogService } from "../../src/catalog/model-catalog.service.ts";
import { ProviderRegistry } from "../../src/catalog/provider-registry.ts";
import type { Db } from "../../src/db/db.module.ts";

/** A generic endpoint's pricing document: two paid models, and a free one capped by tokens. */
export const PRICING = PricingDocument.parse({
  "claude-sonnet-5-5": { input_cost_per_token: 3e-6, output_cost_per_token: 1.5e-5, cache_read_input_token_cost: 3e-7, supports_vision: true },
  "claude-haiku-5-5": { input_cost_per_token: 1e-6, output_cost_per_token: 5e-6, supports_vision: true },
  "free-preview": { free: true, max_run_tokens: 5_000_000, input_cost_per_token: 0, output_cost_per_token: 0 },
});

/** The real providers, without a network: a test that needs one gives its own GET. */
export function registry(http: HttpGet = () => Promise.reject(new FetchFailed("no network in tests"))): ProviderRegistry {
  return new ProviderRegistry(PROVIDERS, http);
}

export function catalogService(db: Db, http?: HttpGet): ModelCatalogService {
  return new ModelCatalogService(db, registry(http));
}
