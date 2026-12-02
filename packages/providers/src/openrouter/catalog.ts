import type { PricePatch } from "@open-macaron/contracts";
import { z } from "zod";
import { type CatalogModel, type CatalogResult, FetchFailed, type ProviderContext } from "../provider.ts";

/** The public model list, fetched from this address only: never from a URL an administrator typed. */
export const OPENROUTER_MODELS_URL = "https://openrouter.ai/api/v1/models?supported_parameters=tools";
/** The whole list is about 1 MB and grows. */
const MAX_CATALOG_BYTES = 8_000_000;

/** One entry of the list, with what macaron reads of it; an entry that doesn't match is left out. */
const FeedModel = z.object({
  id: z.string().min(1).max(200),
  name: z.string().max(200).optional(),
  /** Set on OpenRouter's moving aliases (`~vendor/model-latest`): the model they point at is listed too. */
  alias_target: z.unknown().optional(),
  architecture: z.object({ input_modalities: z.array(z.string()) }).optional(),
  supported_parameters: z.array(z.string()).optional(),
  endpoints: z.array(z.string()).optional(),
  pricing: z.record(z.string(), z.unknown()),
});
type FeedModel = z.infer<typeof FeedModel>;
const Feed = z.object({ data: z.array(z.unknown()) });

/** OpenRouter's per-token prices, by the name Bifrost bills them under. */
const BASE_FIELDS: Readonly<Record<string, string>> = {
  prompt: "input_cost_per_token",
  completion: "output_cost_per_token",
  input_cache_read: "cache_read_input_token_cost",
  input_cache_write: "cache_creation_input_token_cost",
  input_cache_write_1h: "cache_creation_input_token_cost_above_1hr",
};

/** The long-context prices Bifrost knows, by the prompt size OpenRouter starts them at. */
const TIER_FIELDS: ReadonlyMap<number, Readonly<Record<string, string>>> = new Map<number, Readonly<Record<string, string>>>([
  [100_000, { prompt: "input_cost_per_token_above_100k_tokens", completion: "output_cost_per_token_above_100k_tokens" }],
  [128_000, { prompt: "input_cost_per_token_above_128k_tokens", completion: "output_cost_per_token_above_128k_tokens" }],
  [
    200_000,
    {
      prompt: "input_cost_per_token_above_200k_tokens",
      completion: "output_cost_per_token_above_200k_tokens",
      input_cache_read: "cache_read_input_token_cost_above_200k_tokens",
      input_cache_write: "cache_creation_input_token_cost_above_200k_tokens",
    },
  ],
  [272_000, { prompt: "input_cost_per_token_above_272k_tokens", completion: "output_cost_per_token_above_272k_tokens" }],
]);

/**
 * Charged per use of a tool the request asks for, which the gateway can't bill. Runs' sessions
 * may search the web: the budget can then be exceeded by these fees, as USER-KEYS.md says.
 */
const TOLERATED = new Set(["web_search"]);

/**
 * Charges the gateway bills as input or output tokens: harmless when they cost no more than the
 * price per token it applies to them (reasoning tokens are output; images and audio come in with
 * the prompt, and runs send no audio).
 */
const BILLED_AS: Readonly<Record<string, "prompt" | "completion">> = { internal_reasoning: "completion", image: "prompt", audio: "prompt", input_audio_cache: "prompt" };

/**
 * A slash-free name for an OpenRouter id: the gateway reads `vendor/` as one of its own providers.
 * Unambiguous, since OpenRouter's vendors have no `:`.
 */
export function runName(upstreamId: string): string {
  return upstreamId.replace("/", ":");
}

/** Reads the public model list: models that speak the Messages API with tools, each priced per token or unpriced with the reason. */
export async function fetchOpenRouterCatalog({ http }: ProviderContext): Promise<CatalogResult> {
  const answer = await http(OPENROUTER_MODELS_URL, { accept: "application/json" }, { maxBytes: MAX_CATALOG_BYTES });
  if (answer.status !== 200) throw new FetchFailed(`OpenRouter answered HTTP ${String(answer.status)}`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(answer.body);
  } catch {
    parsed = undefined;
  }
  const feed = Feed.safeParse(parsed);
  if (!feed.success) throw new FetchFailed("OpenRouter's answer isn't a model list");
  return { models: feed.data.data.flatMap((entry) => readModel(entry)) };
}

/** Exported for tests: what one entry of the list becomes, or nothing when runs could never use it. */
export function readModel(entry: unknown): CatalogModel[] {
  const parsed = FeedModel.safeParse(entry);
  if (!parsed.success) return [];
  const model = parsed.data;
  if (model.alias_target !== undefined && model.alias_target !== null) return [];
  if (!(model.endpoints ?? []).includes("/api/v1/messages") || !(model.supported_parameters ?? []).includes("tools")) return [];
  const price = readPrice(model);
  return [
    {
      name: runName(model.id),
      upstreamId: model.id,
      ...(model.name === undefined ? {} : { label: model.name }),
      readsImages: model.architecture?.input_modalities.includes("image") ?? false,
      price: typeof price === "string" ? { unpriced: price } : { free: false, patch: price },
    },
  ];
}

/** A price per token as OpenRouter writes it (`"0.000003"`); undefined unless it is one. */
function perToken(value: unknown): number | undefined {
  const number = typeof value === "string" && /^\d+(\.\d+)?(e-?\d+)?$/i.test(value) ? Number(value) : undefined;
  return number !== undefined && Number.isFinite(number) ? number : undefined;
}

/** The model's price patch, or why it can't be billed per token by the gateway. */
function readPrice({ pricing }: FeedModel): PricePatch | string {
  const patch: Record<string, number> = {};
  for (const [field, value] of Object.entries(pricing)) {
    if (field === "overrides") continue;
    const bifrost = BASE_FIELDS[field];
    const amount = perToken(value);
    if (amount === undefined) return field === "prompt" || field === "completion" ? "its price varies by request" : `its ${field} price isn't a number`;
    if (bifrost !== undefined) patch[bifrost] = amount;
    else if (amount > 0 && !TOLERATED.has(field) && !billedAtMost(field, amount, pricing)) return `it charges for ${field.replaceAll("_", " ")}, which the gateway can't bill`;
  }
  const input = patch["input_cost_per_token"];
  const output = patch["output_cost_per_token"];
  if (input === undefined || output === undefined) return "it has no price per token";
  if (input === 0 && output === 0) return "it's free on OpenRouter: macaron runs no free model from a feed";
  const overrides = pricing["overrides"];
  if (overrides === undefined) return patch;
  if (!Array.isArray(overrides)) return "its price tiers can't be read";
  for (const override of overrides) {
    const tier = readTier(override, patch);
    if (typeof tier === "string") return tier;
    Object.assign(patch, tier);
  }
  return patch;
}

/** Whether a charge is one the gateway bills as input or output tokens, at no more than their price. */
function billedAtMost(field: string, amount: number, pricing: Readonly<Record<string, unknown>>): boolean {
  const as = BILLED_AS[field];
  const rate = as === undefined ? undefined : perToken(pricing[as]);
  return rate !== undefined && amount <= rate;
}

/** A long-context price tier as Bifrost fields; refused when it starts at a size, or depends on something, Bifrost doesn't bill by. */
function readTier(override: unknown, base: Readonly<Record<string, number>>): Record<string, number> | string {
  const parsed = z.record(z.string(), z.unknown()).safeParse(override);
  if (!parsed.success) return "its price tiers can't be read";
  const { min_prompt_tokens: threshold, ...prices } = parsed.data;
  if (typeof threshold !== "number") return "its price depends on more than the prompt's size";
  const fields = TIER_FIELDS.get(threshold);
  if (fields === undefined) return `its price changes above ${String(threshold)} prompt tokens, which the gateway can't bill`;
  const tier: Record<string, number> = {};
  for (const [field, value] of Object.entries(prices)) {
    const amount = perToken(value);
    if (amount === undefined) return `its ${field} price above ${String(threshold)} tokens isn't a number`;
    const bifrost = fields[field];
    if (bifrost !== undefined) tier[bifrost] = amount;
    // A price the tier can't carry is fine only when it doesn't change.
    else if (amount !== base[BASE_FIELDS[field] ?? ""] && !(amount === 0 && BASE_FIELDS[field] === undefined)) {
      return `its ${field.replaceAll("_", " ")} price changes above ${String(threshold)} prompt tokens, which the gateway can't bill`;
    }
  }
  return tier;
}
