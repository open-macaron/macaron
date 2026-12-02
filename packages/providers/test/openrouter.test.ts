import { describe, expect, it } from "vitest";
import { FetchFailed, type HttpGet, openrouter } from "../src/index.ts";
import { OPENROUTER_MODELS_URL, readModel, runName } from "../src/openrouter/catalog.ts";

const KEY = "sk-or-v1-secret-000000000001234";
const context = (http: HttpGet) => ({ baseUrl: "https://openrouter.ai/api", http });
const answering =
  (status: number, body: string, calls: { url: string; headers: Readonly<Record<string, string>>; maxBytes: number | undefined }[] = []): HttpGet =>
  (url, headers, options) => {
    calls.push({ url, headers, maxBytes: options?.maxBytes });
    return Promise.resolve({ status, body });
  };

/** An entry of the public list that speaks the Messages API with tools. */
const entry = (pricing: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  id: "anthropic/claude-sonnet-5.5",
  name: "Anthropic: Claude Sonnet 5.5",
  architecture: { input_modalities: ["text", "image", "file"] },
  supported_parameters: ["tools", "max_tokens"],
  endpoints: ["/api/v1/chat/completions", "/api/v1/messages"],
  pricing,
  ...extra,
});
const BASE = { prompt: "0.000002", completion: "0.00001" };
const priceOf = (pricing: Record<string, unknown>) => readModel(entry(pricing))[0]?.price;

describe("openrouter.checkKey", () => {
  it("asks about the key itself, in x-api-key as runs send it", async () => {
    const calls: Parameters<typeof answering>[2] = [];
    expect(await openrouter.checkKey(context(answering(200, JSON.stringify({ data: { label: "sk-or-v1-sec...", limit: null } }), calls)), KEY)).toEqual({ outcome: "accepted" });
    expect(calls).toEqual([{ url: "https://openrouter.ai/api/v1/key", headers: { "x-api-key": KEY, accept: "application/json" }, maxBytes: undefined }]);
  });

  it("reports a refused key, and an answer that isn't about a key, without its content", async () => {
    expect(await openrouter.checkKey(context(answering(401, "{}")), KEY)).toEqual({ outcome: "rejected", status: 401 });
    expect(await openrouter.checkKey(context(answering(502, `bad gateway ${KEY}`)), KEY)).toEqual({ outcome: "unreachable", reason: "OpenRouter answered HTTP 502" });
    expect(await openrouter.checkKey(context(answering(200, "<html></html>")), KEY)).toEqual({ outcome: "unreachable", reason: "OpenRouter's answer isn't a key's description" });
    expect(await openrouter.checkKey(context(() => Promise.reject(new FetchFailed("no answer within 10 seconds"))), KEY)).toEqual({ outcome: "unreachable", reason: "no answer within 10 seconds" });
  });
});

describe("openrouter's catalog", () => {
  it("reads the public list from its own address, with room for its size, the base URL notwithstanding", async () => {
    if (openrouter.catalog.kind !== "feed") throw new Error("OpenRouter publishes its catalog");
    const calls: Parameters<typeof answering>[2] = [];
    const result = await openrouter.catalog.fetch({ baseUrl: "https://elsewhere.example", http: answering(200, JSON.stringify({ data: [entry(BASE), { id: 42 }] }), calls) });
    expect(calls.map(({ url, maxBytes }) => [url, maxBytes])).toEqual([[OPENROUTER_MODELS_URL, 8_000_000]]);
    expect(result.models).toEqual([
      {
        name: "anthropic:claude-sonnet-5.5",
        upstreamId: "anthropic/claude-sonnet-5.5",
        label: "Anthropic: Claude Sonnet 5.5",
        readsImages: true,
        price: { free: false, patch: { input_cost_per_token: 2e-6, output_cost_per_token: 1e-5 } },
      },
    ]);
  });

  it("fails on an answer that isn't the list", async () => {
    if (openrouter.catalog.kind !== "feed") throw new Error("OpenRouter publishes its catalog");
    await expect(openrouter.catalog.fetch(context(answering(503, "")))).rejects.toThrow(new FetchFailed("OpenRouter answered HTTP 503"));
    await expect(openrouter.catalog.fetch(context(answering(200, "{}")))).rejects.toThrow(new FetchFailed("OpenRouter's answer isn't a model list"));
  });

  it("names models without the slash the gateway would read as a provider", () => {
    expect(runName("anthropic/claude-haiku-5.5")).toBe("anthropic:claude-haiku-5.5");
    expect(runName("vendor/model:free")).toBe("vendor:model:free");
  });

  it("leaves out moving aliases, and models without the Messages API or tools", () => {
    expect(readModel(entry(BASE, { alias_target: { slug: "anthropic/claude-sonnet-5.5" } }))).toEqual([]);
    expect(readModel(entry(BASE, { endpoints: ["/api/v1/chat/completions"] }))).toEqual([]);
    expect(readModel(entry(BASE, { supported_parameters: ["max_tokens"] }))).toEqual([]);
  });

  it("maps cache prices and the long-context tiers Bifrost knows, and tolerates per-search fees", () => {
    expect(
      priceOf({
        ...BASE,
        input_cache_read: "0.0000002",
        input_cache_write: "0.0000025",
        input_cache_write_1h: "0.000004",
        web_search: "0.01",
        overrides: [{ min_prompt_tokens: 200000, prompt: "0.000004", completion: "0.00002", input_cache_read: "0.0000004" }],
      }),
    ).toEqual({
      free: false,
      patch: {
        input_cost_per_token: 2e-6,
        output_cost_per_token: 1e-5,
        cache_read_input_token_cost: 2e-7,
        cache_creation_input_token_cost: 2.5e-6,
        cache_creation_input_token_cost_above_1hr: 4e-6,
        input_cost_per_token_above_200k_tokens: 4e-6,
        output_cost_per_token_above_200k_tokens: 2e-5,
        cache_read_input_token_cost_above_200k_tokens: 4e-7,
      },
    });
  });

  it("leaves unpriced, with the reason, what the gateway can't bill per token", () => {
    expect(priceOf({ prompt: "-1", completion: "-1" })).toEqual({ unpriced: "its price varies by request" });
    expect(priceOf({ ...BASE, image: "0.001" })).toEqual({ unpriced: "it charges for image, which the gateway can't bill" });
    expect(priceOf({ ...BASE, internal_reasoning: "0.00002" })).toEqual({ unpriced: "it charges for internal reasoning, which the gateway can't bill" });
    expect(priceOf({ ...BASE, image_output: "0.00003" })).toEqual({ unpriced: "it charges for image output, which the gateway can't bill" });
    expect(priceOf({ ...BASE, request: "0.005" })).toEqual({ unpriced: "it charges for request, which the gateway can't bill" });
    expect(priceOf({ prompt: "0", completion: "0" })).toEqual({ unpriced: "it's free on OpenRouter: macaron runs no free model from a feed" });
    expect(priceOf({ prompt: "0.000002" })).toEqual({ unpriced: "it has no price per token" });
    expect(priceOf({ ...BASE, overrides: [{ min_prompt_tokens: 256000, prompt: "0.000004" }] })).toEqual({ unpriced: "its price changes above 256000 prompt tokens, which the gateway can't bill" });
    expect(priceOf({ ...BASE, overrides: [{ utc_start: 0, utc_end: 1600, prompt: "0.000001" }] })).toEqual({ unpriced: "its price depends on more than the prompt's size" });
    // Bifrost has no cache price above 100K tokens: a higher one there would be billed at the base price.
    expect(priceOf({ ...BASE, input_cache_read: "0.0000002", overrides: [{ min_prompt_tokens: 100000, prompt: "0.000004", input_cache_read: "0.0000004" }] })).toEqual({
      unpriced: "its input cache read price changes above 100000 prompt tokens, which the gateway can't bill",
    });
  });

  it("keeps a model whose reasoning, image and audio tokens cost no more than the tokens the gateway bills them as", () => {
    expect(priceOf({ ...BASE, internal_reasoning: "0.00001", image: "0.000002", audio: "0.000001", input_audio_cache: "0.0000002" })).toEqual({
      free: false,
      patch: { input_cost_per_token: 2e-6, output_cost_per_token: 1e-5 },
    });
  });

  it("keeps a tier's unchanged price that Bifrost has no field for", () => {
    expect(priceOf({ ...BASE, input_cache_read: "0.0000002", overrides: [{ min_prompt_tokens: 100000, prompt: "0.000004", input_cache_read: "0.0000002" }] })).toMatchObject({
      patch: { input_cost_per_token_above_100k_tokens: 4e-6 },
    });
  });
});
