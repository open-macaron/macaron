import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { Capability } from "@open-macaron/contracts";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FieldRefused } from "../../src/common/errors.ts";
import { connectAndMigrate, type Db } from "../../src/db/db.module.ts";
import { adminAudit, llmEndpoints, users } from "../../src/db/schema.ts";
import { EndpointsService } from "../../src/endpoints/endpoints.service.ts";
import { catalogService, PRICING, registry } from "../support/catalog.ts";
import { FEED, fakeOpenRouter } from "../support/openrouter.ts";
import { testEnv } from "../support/env.ts";
import { startPostgres } from "../support/postgres.ts";

const admin = { id: "admin-user", githubLogin: "octocat" };
const openrouter = fakeOpenRouter(() => FEED);
const answers: Record<string, readonly string[]> = {
  "api.anthropic.example": ["160.79.104.10"],
  "gateway.example": ["93.184.215.14"],
  "internal.example": ["10.12.0.4"],
  "openrouter.ai": ["104.18.2.115"],
};
const resolve = (host: string): Promise<readonly string[]> => {
  const found = answers[host];
  return found === undefined ? Promise.reject(new Error("ENOTFOUND")) : Promise.resolve(found);
};
const defaults = JSON.stringify([
  { name: "Anthropic API", baseUrl: "https://api.anthropic.example/" },
  { name: "Internal", baseUrl: "https://internal.example" },
]);

let container: StartedPostgreSqlContainer;
let db: Db;
let service: EndpointsService;

beforeAll(async () => {
  container = await startPostgres();
  db = await connectAndMigrate(container.getConnectionUri());
  await db.insert(users).values({ id: admin.id, name: "The Octocat", email: "octocat@example.test", githubId: 1, githubLogin: admin.githubLogin, role: "admin", capabilities: Capability.options });
  service = new EndpointsService(db, testEnv({ LLM_ENDPOINT_DEFAULTS: defaults }), resolve, catalogService(db, openrouter), registry(openrouter));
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

describe("EndpointsService", () => {
  it("approves the deployment's defaults at start, leaving out a private host", async () => {
    await service.onApplicationBootstrap();
    expect((await service.list()).map(({ name, baseUrl, createdBy }) => ({ name, baseUrl, createdBy }))).toEqual([{ name: "Anthropic API", baseUrl: "https://api.anthropic.example", createdBy: null }]);
  });

  it("never updates a default an admin changed, and never re-adds one", async () => {
    const [anthropic] = await service.list();
    await service.setEnabled(anthropic?.id ?? "", false, admin);
    await service.onApplicationBootstrap();
    const after = await service.list();
    expect(after).toHaveLength(1);
    expect(after[0]?.enabled).toBe(false);
  });

  it("approves an endpoint on a public host with its catalog, audited", async () => {
    const endpoint = await service.approve({ provider: "generic", name: "Company gateway", baseUrl: "https://gateway.example", pricingNote: "Billed by the company.", pricing: PRICING }, admin);
    expect(endpoint).toMatchObject({ name: "Company gateway", provider: "generic", baseUrl: "https://gateway.example", enabled: true, createdBy: "octocat", pricingNote: "Billed by the company." });
    const audits = await db.select().from(adminAudit).where(eq(adminAudit.target, `endpoint:${endpoint.id}`));
    expect(audits.map((audit) => [audit.action, audit.actorId])).toEqual(expect.arrayContaining([["endpoint.approve", admin.id], ["endpoint.pricing", admin.id]]));
    const models = await catalogService(db).listModels(endpoint.id);
    expect(models.map((model) => [model.name, model.offered, model.price?.free])).toEqual([
      ["claude-haiku-5-5", true, false],
      ["claude-sonnet-5-5", true, false],
      ["free-preview", true, true],
    ]);
  });

  it("starts the deployment's defaults with an empty catalog, for an administrator to fill", async () => {
    const [anthropic] = await service.list();
    expect(await catalogService(db).listModels(anthropic?.id ?? "")).toEqual([]);
  });

  it("refuses a private host, an unresolvable one, and a base URL already approved", async () => {
    expect((await refusal(service.approve({ provider: "generic", name: "Internal", baseUrl: "https://internal.example", pricingNote: null, pricing: PRICING }, admin))).message).toMatch(/private or reserved/);
    expect((await refusal(service.approve({ provider: "generic", name: "Metadata", baseUrl: "https://169.254.169.254", pricingNote: null, pricing: PRICING }, admin))).field).toBe("baseUrl");
    expect((await refusal(service.approve({ provider: "generic", name: "Nowhere", baseUrl: "https://nowhere.example", pricingNote: null, pricing: PRICING }, admin))).message).toMatch(/doesn't resolve/);
    expect((await refusal(service.approve({ provider: "generic", name: "Again", baseUrl: "https://gateway.example", pricingNote: null, pricing: PRICING }, admin))).message).toMatch(/approved already/);
  });

  it("enables and disables, audited; only enabled endpoints are offered", async () => {
    const [, gateway] = await service.list();
    await service.setEnabled(gateway?.id ?? "", false, admin);
    expect(await service.enabled()).toEqual([]);
    const enabled = await service.setEnabled(gateway?.id ?? "", true, admin);
    expect(enabled).toMatchObject({ enabled: true, baseUrl: "https://gateway.example" });
    expect((await service.enabled()).map((endpoint) => endpoint.name)).toEqual(["Company gateway"]);
    const actions = (await db.select().from(adminAudit).where(eq(adminAudit.target, `endpoint:${gateway?.id ?? ""}`))).map((row) => row.action);
    expect(actions).toEqual(expect.arrayContaining(["endpoint.approve", "endpoint.disable", "endpoint.enable"]));
    expect((await refusal(service.setEnabled("00000000-0000-4000-8000-000000000000", true, admin))).field).toBe("id");
  });

  it("approves OpenRouter at its own base URL, even beside a generic endpoint there, its catalog unoffered", async () => {
    await service.approve({ provider: "generic", name: "OpenRouter by hand", baseUrl: "https://openrouter.ai/api", pricingNote: null, pricing: PRICING }, admin);
    const endpoint = await service.approve({ provider: "openrouter", name: "OpenRouter", pricingNote: null }, admin);
    expect(endpoint).toMatchObject({ provider: "openrouter", baseUrl: "https://openrouter.ai/api", createdBy: "octocat" });
    const models = await catalogService(db).listModels(endpoint.id);
    expect(models.map((model) => [model.name, model.upstreamId, model.offered, model.price === null ? null : model.priced?.source])).toEqual([
      ["anthropic:claude-sonnet-5.5", "anthropic/claude-sonnet-5.5", false, "feed"],
      ["deepseek:deepseek-v4", "deepseek/deepseek-v4", false, "feed"],
      ["vendor:gratis:free", "vendor/gratis:free", false, null],
      ["vendor:per-request", "vendor/per-request", false, null],
      ["vendor:too-cheap", "vendor/too-cheap", false, null],
    ]);
    expect((await refusal(service.approve({ provider: "openrouter", name: "Again", pricingNote: null }, admin))).message).toMatch(/approved already/);
  });

  it("refuses OpenRouter when its catalog can't be read, storing nothing", async () => {
    const offline = new EndpointsService(db, testEnv(), resolve, catalogService(db), registry());
    const before = await service.list();
    expect((await refusal(offline.approve({ provider: "openrouter", name: "Offline", pricingNote: null }, admin))).message).toMatch(/catalog couldn't be read: no network in tests/);
    expect(await service.list()).toHaveLength(before.length);
  });

  it("keeps one endpoint per provider and base URL in the database itself", async () => {
    await expect(db.insert(llmEndpoints).values({ name: "Dup", baseUrl: "https://gateway.example" })).rejects.toThrow();
    await expect(db.insert(llmEndpoints).values({ name: "Dup", provider: "openrouter", baseUrl: "https://openrouter.ai/api" })).rejects.toThrow();
  });
});
