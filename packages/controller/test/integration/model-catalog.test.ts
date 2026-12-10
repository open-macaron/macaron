import { randomUUID } from "node:crypto";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Capability, Mode, PricingDocument, Ticket } from "@open-macaron/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ModelCatalogService } from "../../src/catalog/model-catalog.service.ts";
import { modelNames, RunModelResolver, runModelRows } from "../../src/catalog/run-model-resolver.ts";
import { FieldRefused } from "../../src/common/errors.ts";
import { connectAndMigrate, type Db } from "../../src/db/db.module.ts";
import { adminAudit, llmEndpointModels, llmEndpoints, llmKeyModeModels, llmKeys, llmModelPrices, users } from "../../src/db/schema.ts";
import type { ChosenKey } from "../../src/keys/llm-keys.service.ts";
import { RunsRepository } from "../../src/runs/runs.repository.ts";
import { catalogService, PRICING } from "../support/catalog.ts";
import { FEED, fakeOpenRouter, feedModel } from "../support/openrouter.ts";
import { runContext } from "../support/fixtures.ts";
import { startPostgres } from "../support/postgres.ts";

const admin = { id: "admin-user", githubLogin: "octocat" };
const SETTINGS = "https://macaron.example.test/settings/key";

let container: StartedPostgreSqlContainer;
let db: Db;
let catalog: ModelCatalogService;
let gateway = "";
let other = "";

beforeAll(async () => {
  container = await startPostgres();
  db = await connectAndMigrate(container.getConnectionUri());
  await db.insert(users).values({ id: admin.id, name: "The Octocat", email: "octocat@example.test", githubId: 1, githubLogin: admin.githubLogin, role: "admin", capabilities: Capability.options });
  const inserted = await db
    .insert(llmEndpoints)
    .values([
      { name: "Gateway", baseUrl: "https://gateway.example" },
      { name: "Other", baseUrl: "https://other.example" },
    ])
    .returning({ id: llmEndpoints.id, name: llmEndpoints.name });
  gateway = inserted.find((row) => row.name === "Gateway")?.id ?? "";
  other = inserted.find((row) => row.name === "Other")?.id ?? "";
  catalog = catalogService(db);
});
afterAll(async () => {
  await db.$client.end();
  await container.stop();
});

async function refusal(promise: Promise<unknown>): Promise<FieldRefused> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof FieldRefused) return error;
    throw error;
  }
  throw new Error("expected a FieldRefused");
}

const idOf = async (endpointId: string, name: string): Promise<string> => (await catalog.listModels(endpointId)).find((model) => model.name === name)?.id ?? "";

describe("ModelCatalogService", () => {
  it("stores an upload: priced and free models offered, a zero price left unpriced, audited", async () => {
    const report = await catalog.uploadPricing(gateway, PricingDocument.parse({ ...PRICING, forgotten: { input_cost_per_token: 0, output_cost_per_token: 0 } }), admin);
    expect(report).toEqual({
      added: ["claude-sonnet-5-5", "claude-haiku-5-5", "free-preview", "forgotten"],
      repriced: [],
      unpriced: [{ name: "forgotten", reason: "input and output must cost more than $0, or the model be marked free with max_run_tokens" }],
    });
    const models = await catalog.listModels(gateway);
    expect(models.map((model) => [model.name, model.offered, model.price === null ? null : model.price.free, model.priced?.source ?? null])).toEqual([
      ["claude-haiku-5-5", true, false, "upload"],
      ["claude-sonnet-5-5", true, false, "upload"],
      ["forgotten", false, null, null],
      ["free-preview", true, true, "upload"],
    ]);
    // Only Bifrost's price fields are kept: capabilities aren't prices.
    expect(models.find((model) => model.name === "claude-sonnet-5-5")?.price).toEqual({ free: false, patch: { input_cost_per_token: 3e-6, output_cost_per_token: 1.5e-5, cache_read_input_token_cost: 3e-7 } });
    const [audit] = await db.select().from(adminAudit).where(eq(adminAudit.action, "endpoint.pricing"));
    expect(audit).toMatchObject({ actorId: admin.id, target: `endpoint:${gateway}` });
  });

  it("keeps every price a model had: a changed price is a new row, an unchanged one none, a dropped model loses its price", async () => {
    const sonnet = await idOf(gateway, "claude-sonnet-5-5");
    const report = await catalog.uploadPricing(
      gateway,
      PricingDocument.parse({ "claude-sonnet-5-5": { input_cost_per_token: 4e-6, output_cost_per_token: 2e-5 }, "claude-haiku-5-5": PRICING["claude-haiku-5-5"], "free-preview": PRICING["free-preview"] }),
      admin,
    );
    expect(report).toEqual({ added: [], repriced: ["claude-sonnet-5-5"], unpriced: [] });
    expect(await db.select({ id: llmModelPrices.id }).from(llmModelPrices).where(eq(llmModelPrices.modelId, sonnet))).toHaveLength(2);
    const dropped = await catalog.uploadPricing(gateway, PricingDocument.parse({ "claude-haiku-5-5": PRICING["claude-haiku-5-5"], "free-preview": PRICING["free-preview"] }), admin);
    expect(dropped.unpriced).toEqual([{ name: "claude-sonnet-5-5", reason: "not in the uploaded document" }]);
    // A model without a price is no longer offered; priced again, an administrator offers it again.
    expect((await catalog.listModels(gateway)).find((model) => model.name === "claude-sonnet-5-5")).toMatchObject({ price: null, offered: false });
    await catalog.uploadPricing(gateway, PRICING, admin);
    expect((await catalog.listModels(gateway)).find((model) => model.name === "claude-sonnet-5-5")).toMatchObject({ price: { free: false }, offered: false });
    await catalog.setOffered(gateway, [sonnet, await idOf(gateway, "claude-haiku-5-5"), await idOf(gateway, "free-preview")], admin);
  });

  it("keeps, in the database itself, a feed from making a model free, a free model without a ceiling, and a price on another model", async () => {
    const haiku = await idOf(gateway, "claude-haiku-5-5");
    await expect(db.insert(llmModelPrices).values({ modelId: haiku, source: "feed", free: true, maxRunTokens: 1000 })).rejects.toThrow();
    await expect(db.insert(llmModelPrices).values({ modelId: haiku, source: "upload", free: true })).rejects.toThrow();
    await expect(db.insert(llmModelPrices).values({ modelId: haiku, source: "upload", free: false })).rejects.toThrow();
    const [sonnetPrice] = await db.select({ id: llmModelPrices.id }).from(llmModelPrices).innerJoin(llmEndpointModels, eq(llmEndpointModels.id, llmModelPrices.modelId)).where(eq(llmEndpointModels.name, "claude-sonnet-5-5"));
    await expect(db.update(llmEndpointModels).set({ priceId: sonnetPrice?.id }).where(eq(llmEndpointModels.id, haiku))).rejects.toThrow();
  });

  it("sets the defaults among offered, priced models of the same endpoint, audited", async () => {
    const [sonnet, haiku, forgotten] = [await idOf(gateway, "claude-sonnet-5-5"), await idOf(gateway, "claude-haiku-5-5"), await idOf(gateway, "forgotten")];
    expect((await refusal(catalog.setDefaults(gateway, { modelId: forgotten, fastModelId: haiku }, admin))).field).toBe("modelId");
    await catalog.uploadPricing(other, PRICING, admin);
    expect((await refusal(catalog.setDefaults(gateway, { modelId: sonnet, fastModelId: await idOf(other, "claude-haiku-5-5") }, admin))).field).toBe("fastModelId");
    // An endpoint's defaults are its own models, in the database too.
    await expect(db.update(llmEndpoints).set({ defaultModelId: await idOf(other, "claude-sonnet-5-5") }).where(eq(llmEndpoints.id, gateway))).rejects.toThrow();
    const models = await catalog.setDefaults(gateway, { modelId: sonnet, fastModelId: haiku }, admin);
    expect(models.filter((model) => model.isDefault || model.isDefaultFast).map((model) => [model.name, model.isDefault, model.isDefaultFast])).toEqual([
      ["claude-haiku-5-5", false, true],
      ["claude-sonnet-5-5", true, false],
    ]);
  });

  it("offers what an administrator chooses, never leaving a default out", async () => {
    const [sonnet, haiku, free] = [await idOf(gateway, "claude-sonnet-5-5"), await idOf(gateway, "claude-haiku-5-5"), await idOf(gateway, "free-preview")];
    expect((await refusal(catalog.setOffered(gateway, [sonnet], admin))).message).toMatch(/default models must stay offered/);
    expect((await refusal(catalog.setOffered(gateway, [sonnet, haiku, await idOf(other, "free-preview")], admin))).field).toBe("modelIds");
    expect((await refusal(catalog.setOffered(gateway, [sonnet, haiku, await idOf(gateway, "forgotten")], admin))).message).toBe("forgotten can't be offered: it has no usable price.");
    const models = await catalog.setOffered(gateway, [sonnet, haiku], admin);
    expect(models.filter((model) => model.offered).map((model) => model.name)).toEqual(["claude-haiku-5-5", "claude-sonnet-5-5"]);
    await catalog.setOffered(gateway, [sonnet, haiku, free], admin);
  });

  it("lists what an endpoint offers its users: offered, priced, its defaults flagged", async () => {
    expect((await catalog.offered(gateway)).map((model) => [model.name, model.free, model.isDefault, model.isDefaultFast])).toEqual([
      ["claude-haiku-5-5", false, false, true],
      ["claude-sonnet-5-5", false, true, false],
      ["free-preview", true, false, false],
    ]);
  });

  it("refuses an upload for an unknown endpoint", async () => {
    expect((await refusal(catalog.uploadPricing("00000000-0000-4000-8000-000000000000", PRICING, admin))).field).toBe("id");
  });
});

describe("ModelCatalogService.sync", () => {
  let feed: readonly unknown[] = FEED;
  let openrouter = "";
  const synced = (): ModelCatalogService => catalogService(db, fakeOpenRouter(() => feed));

  beforeAll(async () => {
    const [row] = await db.insert(llmEndpoints).values({ name: "OpenRouter", provider: "openrouter", baseUrl: "https://openrouter.ai/api" }).returning({ id: llmEndpoints.id });
    openrouter = row?.id ?? "";
  });

  it("adds the feed's models unoffered, aliased to OpenRouter's ids, leaving unpriced what the gateway can't bill or what costs too little", async () => {
    const report = await synced().sync(openrouter, undefined);
    expect(report).toEqual({
      added: ["anthropic:claude-sonnet-5.5", "deepseek:deepseek-v4", "vendor:per-request", "vendor:gratis:free", "vendor:too-cheap"],
      repriced: [],
      unpriced: [
        { name: "vendor:per-request", reason: "it charges for request, which the gateway can't bill" },
        { name: "vendor:gratis:free", reason: "it's free on OpenRouter: macaron runs no free model from a feed" },
        { name: "vendor:too-cheap", reason: "its input or output price is below $0.01 per million tokens" },
      ],
    });
    const sonnet = (await catalog.listModels(openrouter)).find((model) => model.name === "anthropic:claude-sonnet-5.5");
    expect(sonnet).toMatchObject({ upstreamId: "anthropic/claude-sonnet-5.5", offered: false, readsImages: true, priced: { source: "feed" } });
    expect(sonnet?.price).toEqual({ free: false, patch: { input_cost_per_token: 2e-6, output_cost_per_token: 1e-5, cache_read_input_token_cost: 1e-7 } });
    // The daily sync has no administrator: nothing to audit, the price rows are the history.
    expect(await db.select().from(adminAudit).where(eq(adminAudit.target, `endpoint:${openrouter}`))).toEqual([]);
  });

  it("applies a price change as a new row, keeps what an administrator offered, and unprices a model the feed dropped, audited when asked for", async () => {
    const [sonnet, deepseek] = [await idOf(openrouter, "anthropic:claude-sonnet-5.5"), await idOf(openrouter, "deepseek:deepseek-v4")];
    await catalog.setOffered(openrouter, [sonnet, deepseek], admin);
    feed = [feedModel("anthropic/claude-sonnet-5.5", { prompt: "0.0000015", completion: "0.0000075" }), ...FEED.slice(2)];
    const report = await synced().sync(openrouter, admin);
    expect(report.repriced).toEqual(["anthropic:claude-sonnet-5.5"]);
    expect(report.unpriced).toContainEqual({ name: "deepseek:deepseek-v4", reason: "no longer in the provider's catalog" });
    const models = await catalog.listModels(openrouter);
    expect(models.find((model) => model.id === sonnet)).toMatchObject({ offered: true, price: { free: false, patch: { input_cost_per_token: 1.5e-6, output_cost_per_token: 7.5e-6 } } });
    expect(models.find((model) => model.id === deepseek)).toMatchObject({ offered: false, price: null });
    expect(await db.select({ id: llmModelPrices.id }).from(llmModelPrices).where(eq(llmModelPrices.modelId, sonnet))).toHaveLength(2);
    expect((await db.select().from(adminAudit).where(eq(adminAudit.target, `endpoint:${openrouter}`))).map((row) => row.action)).toContain("endpoint.sync");
  });

  it("refuses to sync an endpoint priced by uploads, or when the feed can't be read, changing nothing", async () => {
    expect((await refusal(synced().sync(gateway, admin))).message).toMatch(/come from uploads/);
    const before = await catalog.listModels(openrouter);
    expect((await refusal(catalog.sync(openrouter, admin))).message).toMatch(/couldn't be read: no network in tests/);
    expect(await catalog.listModels(openrouter)).toEqual(before);
    expect((await refusal(catalog.uploadPricing(openrouter, PRICING, admin))).message).toMatch(/come from its provider/);
  });
});

describe("RunModelResolver", () => {
  const resolver = (): RunModelResolver => new RunModelResolver(db);
  let keyCount = 0;

  /** A key of the admin on `endpointId` (its seal never opened here), with the picks given by name. */
  async function keyOn(endpointId: string, picks: { model?: string; fast?: string; modes?: Partial<Record<Mode, string>> } = {}): Promise<ChosenKey> {
    keyCount += 1;
    const name = `Key ${String(keyCount)}`;
    const pick = async (model: string | undefined): Promise<string | null> => (model === undefined ? null : await idOf(endpointId, model));
    const [key] = await db
      .insert(llmKeys)
      .values({
        userId: admin.id,
        name,
        endpointId,
        kekVersion: 1,
        iv: Buffer.alloc(12),
        ciphertext: Buffer.alloc(16),
        tag: Buffer.alloc(16),
        last4: "0000",
        validatedAt: new Date(),
        modelId: await pick(picks.model),
        fastModelId: await pick(picks.fast),
      })
      .returning({ id: llmKeys.id });
    if (key === undefined) throw new Error("no key");
    for (const [mode, model] of Object.entries(picks.modes ?? {})) {
      await db.insert(llmKeyModeModels).values({ keyId: key.id, endpointId, mode: Mode.parse(mode), modelId: await idOf(endpointId, model) });
    }
    return { id: key.id, name, endpointId };
  }

  it("runs on the endpoint's defaults when a key picks nothing, at their current prices", async () => {
    const resolved = await resolver().forKey(await keyOn(gateway), "plan", SETTINGS);
    if (!("models" in resolved)) throw new Error(resolved.refusal);
    expect(modelNames(resolved.models)).toEqual({ model: "claude-sonnet-5-5", fastModel: "claude-haiku-5-5", reviewModel: "claude-sonnet-5-5" });
    expect(resolved.models.model.price).toMatchObject({ free: false });
    expect(runModelRows(resolved.models).map((row) => row.role)).toEqual(["model", "fast"]);
  });

  it("runs on a key's picks; a review on its review pick, a full review's rule checks too when it differs", async () => {
    const key = await keyOn(gateway, { model: "free-preview", modes: { review: "claude-sonnet-5-5" } });
    const plan = await resolver().forKey(key, "plan", SETTINGS);
    expect("models" in plan ? modelNames(plan.models) : plan).toEqual({ model: "free-preview", fastModel: "claude-haiku-5-5", reviewModel: "free-preview" });
    const review = await resolver().forKey(key, "review", SETTINGS);
    expect("models" in review ? review.models.model.name : review).toBe("claude-sonnet-5-5");
    const full = await resolver().forKey(key, "full_review", SETTINGS);
    if (!("models" in full)) throw new Error(full.refusal);
    expect([full.models.model.name, full.models.review?.name]).toEqual(["free-preview", "claude-sonnet-5-5"]);
    expect(runModelRows(full.models).map((row) => row.role)).toEqual(["model", "fast", "review"]);
  });

  it("runs each mode on the key's pick for it, the others on the key's model", async () => {
    const key = await keyOn(gateway, { model: "free-preview", modes: { implement: "claude-sonnet-5-5", verify: "claude-haiku-5-5", full_review: "claude-sonnet-5-5", review: "claude-sonnet-5-5" } });
    const modelOf = async (mode: Mode): Promise<unknown> => {
      const resolved = await resolver().forKey(key, mode, SETTINGS);
      return "models" in resolved ? [resolved.models.model.name, resolved.models.review?.name] : resolved;
    };
    expect(await modelOf("implement")).toEqual(["claude-sonnet-5-5", undefined]);
    expect(await modelOf("verify")).toEqual(["claude-haiku-5-5", undefined]);
    expect(await modelOf("plan")).toEqual(["free-preview", undefined]);
    // Its rules on the review pick, which is its own model here: no rule session of their own.
    expect(await modelOf("full_review")).toEqual(["claude-sonnet-5-5", undefined]);
    const haiku = await idOf(gateway, "claude-haiku-5-5");
    await db.update(llmEndpointModels).set({ offered: false }).where(eq(llmEndpointModels.id, haiku));
    expect(await resolver().forKey(key, "verify", SETTINGS)).toEqual({ refusal: `the model your key "${key.name}" picks for verify (claude-haiku-5-5) isn't offered at a price any more: pick another on macaron (${SETTINGS})` });
    await db.update(llmEndpointModels).set({ offered: true }).where(eq(llmEndpointModels.id, haiku));
  });

  it("refuses a run when the endpoint has no default and the key picks none, or a pick or default isn't offered at a price", async () => {
    await db.update(llmEndpointModels).set({ offered: true }).where(eq(llmEndpointModels.id, await idOf(other, "free-preview")));
    const onOther = await keyOn(other);
    expect(await resolver().forKey(onOther, "plan", SETTINGS)).toEqual({ refusal: `Other has no default model, and your key "${onOther.name}" picks none: pick its models on macaron (${SETTINGS})` });
    const picked = await keyOn(gateway, { model: "free-preview" });
    await catalog.setOffered(gateway, [await idOf(gateway, "claude-sonnet-5-5"), await idOf(gateway, "claude-haiku-5-5")], admin);
    expect(await resolver().forKey(picked, "plan", SETTINGS)).toEqual({ refusal: `the model your key "${picked.name}" picks (free-preview) isn't offered at a price any more: pick another on macaron (${SETTINGS})` });
    await catalog.setOffered(gateway, [await idOf(gateway, "claude-sonnet-5-5"), await idOf(gateway, "claude-haiku-5-5"), await idOf(gateway, "free-preview")], admin);
    // A rule check refuses a review model gone stale; a plan doesn't use it.
    await db.update(llmEndpointModels).set({ offered: false }).where(eq(llmEndpointModels.id, await idOf(gateway, "claude-sonnet-5-5")));
    const defaults = await keyOn(gateway, { model: "free-preview" });
    expect(await resolver().forKey(defaults, "plan", SETTINGS)).toMatchObject({ models: { model: { name: "free-preview" } } });
    const reviewing = await keyOn(gateway, { modes: { review: "free-preview" } });
    expect(await resolver().forKey(reviewing, "plan", SETTINGS)).toEqual({
      refusal: `Gateway's default model (claude-sonnet-5-5) isn't offered at a price: pick models for your key "${reviewing.name}" on macaron, or ask an administrator (${SETTINGS})`,
    });
    await db.update(llmEndpointModels).set({ offered: true }).where(eq(llmEndpointModels.id, await idOf(gateway, "claude-sonnet-5-5")));
  });

  it("keeps a key's picks on its own endpoint, in the database itself", async () => {
    const key = await keyOn(gateway);
    await expect(db.update(llmKeys).set({ modelId: await idOf(other, "claude-sonnet-5-5") }).where(eq(llmKeys.id, key.id))).rejects.toThrow();
    await expect(db.insert(llmKeyModeModels).values({ keyId: key.id, endpointId: gateway, mode: "plan", modelId: await idOf(other, "claude-sonnet-5-5") })).rejects.toThrow();
    await expect(db.insert(llmKeyModeModels).values({ keyId: key.id, endpointId: other, mode: "plan", modelId: await idOf(other, "claude-sonnet-5-5") })).rejects.toThrow();
  });

  it("tells settlement whether a run was minted on free models only, from what it recorded", async () => {
    const runs = new RunsRepository(db);
    const minted = async (fast: string, loop: number): Promise<string> => {
      const resolved = await resolver().forKey(await keyOn(gateway, { model: "free-preview", fast }), "plan", SETTINGS);
      if (!("models" in resolved)) throw new Error(resolved.refusal);
      const thread = await runs.thread("org-x/repo-a", 900 + loop, "issue");
      const run = await runs.createRun({
        threadId: thread.id,
        ticket: Ticket.parse(`t_${String(loop).padStart(43, "7")}`),
        mode: "plan",
        harness: "claude",
        model: "free-preview",
        fastModel: fast,
        context: runContext(),
        route: { mode: "plan", subject: { kind: "issue", number: 900 + loop }, checkout: { from: "defaultBranch" }, branch: `macaron/${String(900 + loop)}-plan` },
        limitMicros: 500_000,
        triggerGithubId: 1,
        payerId: admin.id,
        llmKeyId: null,
        models: runModelRows(resolved.models),
      });
      return run.id;
    };
    expect(await resolver().allFree(await minted("free-preview", 1))).toBe(true);
    expect(await resolver().allFree(await minted("claude-haiku-5-5", 2))).toBe(false);
    // A run from before run_models (the previous release's) says nothing.
    expect(await resolver().allFree(randomUUID())).toBeUndefined();
  });
});
