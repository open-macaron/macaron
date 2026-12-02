import type { Provider } from "../provider.ts";
import { fetchOpenRouterCatalog } from "./catalog.ts";
import { checkOpenRouterKey } from "./check-key.ts";

/**
 * OpenRouter, through its Anthropic-compatible Messages API: keys are checked on `/v1/key`, models
 * and prices come from its public list. Its model ids have a slash the gateway would read as a
 * provider, so runs use slash-free names the key aliases back to the ids.
 */
export const openrouter: Provider = {
  id: "openrouter",
  fixedBaseUrl: "https://openrouter.ai/api",
  gateway: { providerType: "anthropic", aliases: true },
  checkKey: checkOpenRouterKey,
  catalog: { kind: "feed", fetch: fetchOpenRouterCatalog },
};
