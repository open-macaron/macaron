import { fileURLToPath } from "node:url";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { type ConfigSnapshot, loadConfigTree, type RepoConfig } from "@open-macaron/contracts";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FieldRefused } from "../../src/common/errors.ts";
import { connectAndMigrate, type Db } from "../../src/db/db.module.ts";
import { users } from "../../src/db/schema.ts";
import { ModelPreferencesService, type OfferedNames } from "../../src/keys/model-preferences.service.ts";
import { FakeClock } from "../support/fakes.ts";
import { startPostgres } from "../support/postgres.ts";

const SETTINGS = "https://macaron.example.test/settings/key";
/** What enabled endpoints offer at a price: `free-preview` is free and capped by tokens; `forgotten` is offered nowhere. */
const offered: OfferedNames = () => Promise.resolve({ models: ["claude-haiku-5-5", "claude-sonnet-5-5", "free-preview"], free: ["free-preview"] });

let container: StartedPostgreSqlContainer;
let db: Db;
let service: ModelPreferencesService;
let config: RepoConfig;

beforeAll(async () => {
  container = await startPostgres();
  db = await connectAndMigrate(container.getConnectionUri());
  const snapshot: ConfigSnapshot = await loadConfigTree(fileURLToPath(new URL("../../../contracts/test/fixtures/config", import.meta.url)));
  const found = snapshot.repos.values().next().value;
  if (found === undefined) throw new Error("the configuration fixtures have no repository");
  config = found;
  await db.insert(users).values({ id: "alice", name: "Alice", email: "alice@example.test", githubId: 31, githubLogin: "alice" });
  service = new ModelPreferencesService(db, offered, new FakeClock(new Date("2026-11-04T12:00:00Z")));
});
afterAll(async () => {
  await db.$client.end();
  await container.stop();
});

describe("ModelPreferencesService", () => {
  it("offers the models endpoints offer at a price and the free ones, and nothing picked yet", async () => {
    expect(await service.mine("alice")).toEqual({ models: ["claude-haiku-5-5", "claude-sonnet-5-5", "free-preview"], free: ["free-preview"], preference: {} });
  });

  it("refuses a pick no endpoint offers at a price, naming its field", async () => {
    await expect(service.save("alice", { model: "forgotten" })).rejects.toThrow(FieldRefused);
    await expect(service.save("alice", { model: "unknown-model" })).rejects.toThrow(/isn't offered at a price/);
    await expect(service.save("alice", { fastModel: "forgotten" })).rejects.toMatchObject({ field: "fastModel" });
    expect((await service.mine("alice")).preference).toEqual({});
  });

  it("accepts a free model as a pick", async () => {
    expect(await service.save("alice", { model: "free-preview" })).toMatchObject({ preference: { model: "free-preview" } });
    await service.save("alice", {});
  });

  it("refuses a review model without a price, naming its field", async () => {
    await expect(service.save("alice", { reviewModel: "forgotten" })).rejects.toMatchObject({ field: "reviewModel" });
  });

  it("stores the picks, and a run uses them over the configuration's defaults", async () => {
    expect(await service.save("alice", { model: "claude-haiku-5-5", fastModel: "claude-haiku-5-5" })).toMatchObject({ preference: { model: "claude-haiku-5-5", fastModel: "claude-haiku-5-5" } });
    expect(await service.resolve("alice", "plan", config, SETTINGS)).toEqual({ models: { model: "claude-haiku-5-5", fastModel: "claude-haiku-5-5", reviewModel: "claude-haiku-5-5" } });
  });

  it("checks rules on the user's default model", async () => {
    expect(await service.resolve("alice", "review", config, SETTINGS)).toEqual({ models: { model: "claude-haiku-5-5", fastModel: "claude-haiku-5-5", reviewModel: "claude-haiku-5-5" } });
  });

  it("checks rules on the review model the user picked, for a review and a full review's rule sessions", async () => {
    await service.save("alice", { model: "free-preview", reviewModel: "claude-sonnet-5-5" });
    expect(await service.resolve("alice", "review", config, SETTINGS)).toEqual({ models: { model: "claude-sonnet-5-5", fastModel: config.fastModel, reviewModel: "claude-sonnet-5-5" } });
    expect(await service.resolve("alice", "full_review", config, SETTINGS)).toEqual({ models: { model: "free-preview", fastModel: config.fastModel, reviewModel: "claude-sonnet-5-5" } });
  });

  it("leaves every choice to the configuration when the user picked nothing", async () => {
    await service.save("alice", {});
    expect(await service.resolve("alice", "review", config, SETTINGS)).toEqual({ models: { model: config.model, fastModel: config.fastModel, reviewModel: config.model } });
  });

  it("refuses a run whose pick is no longer offered, pointing at the key page", async () => {
    await service.save("alice", { reviewModel: "claude-haiku-5-5" });
    // An administrator stopped offering it.
    const repriced = new ModelPreferencesService(db, () => Promise.resolve({ models: ["claude-sonnet-5-5"], free: [] }), new FakeClock(new Date()));
    const resolved = await repriced.resolve("alice", "review", config, SETTINGS);
    expect(resolved).toEqual({ refusal: expect.stringContaining("the review model you picked (claude-haiku-5-5)") });
    expect(JSON.stringify(resolved)).toContain(SETTINGS);
    // A run that checks no rule doesn't use it.
    expect(await repriced.resolve("alice", "plan", config, SETTINGS)).toMatchObject({ models: { model: config.model } });
  });
});
