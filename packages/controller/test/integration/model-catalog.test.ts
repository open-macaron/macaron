import { randomUUID } from "node:crypto";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Capability, PricingDocument, Ticket } from "@open-macaron/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ModelCatalogService } from "../../src/catalog/model-catalog.service.ts";
import { RunModelResolver, runModelRows } from "../../src/catalog/run-model-resolver.ts";
import { FieldRefused } from "../../src/common/errors.ts";
import { connectAndMigrate, type Db } from "../../src/db/db.module.ts";
import { adminAudit, llmEndpointModels, llmEndpoints, llmModelPrices, users } from "../../src/db/schema.ts";
import { RunsRepository } from "../../src/runs/runs.repository.ts";
import { catalogService, PRICING } from "../support/catalog.ts";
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
    expect((await refusal(catalog.setOffered(gateway, [sonnet, haiku, await idOf(gateway, "forgotten")], admin))).message).toBe("forgotten can't be offered without a price: upload one first.");
    const models = await catalog.setOffered(gateway, [sonnet, haiku], admin);
    expect(models.filter((model) => model.offered).map((model) => model.name)).toEqual(["claude-haiku-5-5", "claude-sonnet-5-5"]);
    await catalog.setOffered(gateway, [sonnet, haiku, free], admin);
  });

  it("lists what enabled endpoints offer at a price, and what is free on all of them", async () => {
    await db.update(llmEndpoints).set({ enabled: false }).where(eq(llmEndpoints.id, other));
    expect(await catalog.offeredNames()).toEqual({ models: ["claude-haiku-5-5", "claude-sonnet-5-5", "free-preview"], free: ["free-preview"] });
    await db.update(llmEndpoints).set({ enabled: true }).where(eq(llmEndpoints.id, other));
  });

  it("refuses an upload for an unknown endpoint", async () => {
    expect((await refusal(catalog.uploadPricing("00000000-0000-4000-8000-000000000000", PRICING, admin))).field).toBe("id");
  });
});

describe("RunModelResolver", () => {
  const resolver = (): RunModelResolver => new RunModelResolver(db);

  it("gives a run the endpoint's models with their current prices, the review model only when asked", async () => {
    const resolved = await resolver().forNames(gateway, { model: "claude-sonnet-5-5", fast: "claude-haiku-5-5" }, SETTINGS);
    if (!("models" in resolved)) throw new Error(resolved.refusal);
    expect(resolved.models.model).toMatchObject({ name: "claude-sonnet-5-5", upstreamId: "claude-sonnet-5-5", price: { free: false } });
    expect(resolved.models.review).toBeUndefined();
    expect(runModelRows(resolved.models).map((row) => row.role)).toEqual(["model", "fast"]);
  });

  it("refuses a model the endpoint doesn't offer at a price, naming the endpoint and the key page", async () => {
    await db.update(llmEndpointModels).set({ offered: false }).where(eq(llmEndpointModels.id, await idOf(other, "free-preview")));
    expect(await resolver().forNames(other, { model: "claude-sonnet-5-5", fast: "free-preview" }, SETTINGS)).toEqual({
      refusal: `Other doesn't offer free-preview at a price macaron knows: pick other models, or use another key (${SETTINGS})`,
    });
    expect(await resolver().forNames(gateway, { model: "forgotten", fast: "claude-haiku-5-5" }, SETTINGS)).toMatchObject({ refusal: expect.stringContaining("forgotten") });
  });

  it("tells settlement whether a run was minted on free models only, from what it recorded", async () => {
    const runs = new RunsRepository(db);
    const minted = async (fast: string, loop: number): Promise<string> => {
      const resolved = await resolver().forNames(gateway, { model: "free-preview", fast }, SETTINGS);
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
