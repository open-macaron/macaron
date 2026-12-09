import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PricingDocument } from "@open-macaron/contracts";
import { describe, expect, it } from "vitest";
import { FetchFailed, generic, type HttpGet } from "../src/index.ts";

const KEY = "sk-ant-secret-0000000000001234";
const context = (http: HttpGet) => ({ baseUrl: "https://api.example.com", http });

/** An endpoint answering `status` and `body`, remembering what it was asked. */
function endpoint(status: number, body: string): { get: HttpGet; calls: { url: string; headers: Readonly<Record<string, string>> }[] } {
  const calls: { url: string; headers: Readonly<Record<string, string>> }[] = [];
  return {
    calls,
    get: (url, headers) => {
      calls.push({ url, headers });
      return Promise.resolve({ status, body });
    },
  };
}

describe("generic.checkKey", () => {
  it("lists the models with the key in x-api-key", async () => {
    const fake = endpoint(200, JSON.stringify({ data: [{ id: "claude-sonnet-5-5" }, { id: "claude-haiku-5-5" }], has_more: false }));
    expect(await generic.checkKey(context(fake.get), KEY)).toEqual({ outcome: "accepted", models: ["claude-sonnet-5-5", "claude-haiku-5-5"] });
    expect(fake.calls).toEqual([{ url: "https://api.example.com/v1/models?limit=1000", headers: { "x-api-key": KEY, "anthropic-version": "2023-06-01", accept: "application/json" } }]);
  });

  it("reports a refused key", async () => {
    expect(await generic.checkKey(context(endpoint(401, "{}").get), KEY)).toEqual({ outcome: "rejected", status: 401 });
    expect(await generic.checkKey(context(endpoint(403, "{}").get), KEY)).toEqual({ outcome: "rejected", status: 403 });
  });

  it("reports an endpoint that redirects, fails, answers something else or nothing, without its answer", async () => {
    expect(await generic.checkKey(context(endpoint(307, "").get), KEY)).toEqual({ outcome: "unreachable", reason: "the endpoint answered with a redirect" });
    expect(await generic.checkKey(context(endpoint(502, `upstream said: ${KEY}`).get), KEY)).toEqual({ outcome: "unreachable", reason: "the endpoint answered HTTP 502" });
    expect(await generic.checkKey(context(endpoint(200, "<html>login</html>").get), KEY)).toEqual({ outcome: "unreachable", reason: "the endpoint's answer isn't a model list" });
    const failing = (error: Error): HttpGet => () => Promise.reject(error);
    expect(await generic.checkKey(context(failing(new Error("ECONNREFUSED"))), KEY)).toEqual({ outcome: "unreachable", reason: "the endpoint couldn't be reached" });
    expect(await generic.checkKey(context(failing(new FetchFailed("no answer within 10 seconds"))), KEY)).toEqual({ outcome: "unreachable", reason: "no answer within 10 seconds" });
  });
});

describe("generic pricing documents", () => {
  const parse = (document: unknown) => {
    if (generic.catalog.kind !== "upload") throw new Error("generic endpoints are priced by upload");
    return generic.catalog.parse(PricingDocument.parse(document)).models;
  };

  it("reads the pinned price list as it is today: priced models and a free one with its ceiling", () => {
    const pinned: unknown = JSON.parse(readFileSync(join(import.meta.dirname, "../../../deploy/bifrost/pricing.json"), "utf8"));
    const models = parse(pinned);
    expect(models.map((model) => [model.name, model.upstreamId === model.name, "unpriced" in model.price ? "unpriced" : model.price.free ? "free" : "priced"])).toEqual([
      ["claude-haiku-5-5", true, "priced"],
      ["claude-opus-5-5", true, "priced"],
      ["claude-sonnet-5-5", true, "priced"],
      ["rits/meta-models/Muse-Spark-Open-816B-A42B-NVFP4", true, "free"],
    ]);
    expect(models.find((model) => model.name === "rits/meta-models/Muse-Spark-Open-816B-A42B-NVFP4")?.price).toEqual({ free: true, maxRunTokens: 50_000_000 });
    // Token limits and capabilities aren't prices.
    const sonnet = models.find((model) => model.name === "claude-sonnet-5-5")?.price;
    expect(sonnet !== undefined && "patch" in sonnet ? Object.keys(sonnet.patch) : []).not.toContain("max_input_tokens");
  });

  it("leaves a model unpriced when a zero price is a forgotten one, or a free mark is incomplete", () => {
    const models = parse({
      forgotten: { input_cost_per_token: 0, output_cost_per_token: 0 },
      "half-priced": { input_cost_per_token: 0.000001 },
      "free-uncapped": { free: true, input_cost_per_token: 0, output_cost_per_token: 0 },
      "free-but-priced": { free: true, max_run_tokens: 1000, input_cost_per_token: 0.000001, output_cost_per_token: 0 },
      seeing: { input_cost_per_token: 0.000001, output_cost_per_token: 0.000005, supports_vision: true },
      "bad-mark": { free: "yes", max_run_tokens: 1000, input_cost_per_token: 0, output_cost_per_token: 0 },
    });
    expect(models.map((model) => [model.name, "unpriced" in model.price ? model.price.unpriced : "ok", model.readsImages])).toEqual([
      ["forgotten", "input and output must cost more than $0, or the model be marked free with max_run_tokens", false],
      ["half-priced", "input and output must cost more than $0, or the model be marked free with max_run_tokens", false],
      ["free-uncapped", "free without max_run_tokens: nothing would cap its runs", false],
      ["free-but-priced", "free, yet priced (input_cost_per_token)", false],
      ["seeing", "ok", true],
      ["bad-mark", "its free, max_run_tokens or supports_vision isn't valid", false],
    ]);
  });

  it("refuses names Bifrost would read as patterns, and an empty document", () => {
    expect(PricingDocument.safeParse({ "*": { input_cost_per_token: 1, output_cost_per_token: 1 } }).success).toBe(false);
    expect(PricingDocument.safeParse({ "regex:.*": { input_cost_per_token: 1, output_cost_per_token: 1 } }).success).toBe(false);
    expect(PricingDocument.safeParse({}).success).toBe(false);
  });
});
