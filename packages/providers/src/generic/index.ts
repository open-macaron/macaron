import type { Provider } from "../provider.ts";
import { checkAnthropicKey } from "./check-key.ts";
import { parsePricingDocument } from "./pricing-document.ts";

/**
 * Any Anthropic-compatible API at a base URL an administrator approves (an internal gateway, the
 * Anthropic API): keys are checked on its model list, models and prices come from the pricing
 * document an administrator uploads.
 */
export const generic: Provider = {
  id: "generic",
  gateway: { providerType: "anthropic", aliases: false },
  checkKey: checkAnthropicKey,
  catalog: { kind: "upload", parse: parsePricingDocument },
};
