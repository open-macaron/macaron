import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import type { ModelPrice } from "@open-macaron/contracts";
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/db.module.ts";
import { llmEndpointModels, llmEndpoints, llmModelPrices, runModels } from "../db/schema.ts";
import { toModelPrice } from "./model-catalog.service.ts";

/** One model a run may use: its catalog row and the price it is minted with. */
export interface RunModel {
  readonly id: string;
  readonly name: string;
  readonly upstreamId: string;
  readonly priceId: string;
  readonly price: ModelPrice;
}

export type RunModelRole = "model" | "fast" | "review";

/** The models of a run, by role; the review model only when a full review's rule checks run on another one. */
export interface RunModels {
  readonly model: RunModel;
  readonly fast: RunModel;
  readonly review?: RunModel | undefined;
}

/** A run's models by role, as `run_models` stores them. */
export function runModelRows(models: RunModels): readonly { readonly role: RunModelRole; readonly modelId: string; readonly priceId: string }[] {
  const roles: [RunModelRole, RunModel | undefined][] = [
    ["model", models.model],
    ["fast", models.fast],
    ["review", models.review],
  ];
  return roles.flatMap(([role, model]) => (model === undefined ? [] : [{ role, modelId: model.id, priceId: model.priceId }]));
}

/** Every distinct model a run's key allows. */
export function keyRunModels(models: RunModels): readonly RunModel[] {
  return [...new Map([models.model, models.fast, ...(models.review === undefined ? [] : [models.review])].map((model) => [model.id, model])).values()];
}

/**
 * Turns the models a run asks for into the catalog rows of the endpoint that pays for it, with
 * their current prices; and tells settlement what a run was minted with.
 */
@Injectable()
export class RunModelResolver {
  constructor(@InjectDrizzle() private readonly db: Db) {}

  /**
   * The endpoint's offered, priced models named `names`, or why the run can't use them, in words
   * for the thread (`settings` is the key page's address).
   */
  async forNames(endpointId: string, names: { readonly model: string; readonly fast: string; readonly review?: string | undefined }, settings: string): Promise<{ readonly models: RunModels } | { readonly refusal: string }> {
    const wanted = [...new Set([names.model, names.fast, ...(names.review === undefined ? [] : [names.review])])];
    const rows = await this.db
      .select({ model: llmEndpointModels, price: llmModelPrices, endpointName: llmEndpoints.name })
      .from(llmEndpointModels)
      .innerJoin(llmEndpoints, eq(llmEndpoints.id, llmEndpointModels.endpointId))
      .leftJoin(llmModelPrices, eq(llmModelPrices.id, llmEndpointModels.priceId))
      .where(and(eq(llmEndpointModels.endpointId, endpointId), inArray(llmEndpointModels.name, wanted)));
    const found = new Map<string, RunModel>();
    for (const { model, price } of rows) {
      if (model.offered && price !== null) found.set(model.name, { id: model.id, name: model.name, upstreamId: model.upstreamId, priceId: price.id, price: toModelPrice(price) });
    }
    const missing = wanted.filter((name) => !found.has(name));
    if (missing.length > 0) {
      const [endpoint] = await this.db.select({ name: llmEndpoints.name }).from(llmEndpoints).where(eq(llmEndpoints.id, endpointId));
      return { refusal: `${endpoint?.name ?? "this key's endpoint"} doesn't offer ${missing.join(" and ")} at a price macaron knows: pick other models, or use another key (${settings})` };
    }
    const pick = (name: string): RunModel => {
      const model = found.get(name);
      if (model === undefined) throw new Error(`${name} vanished`);
      return model;
    };
    return { models: { model: pick(names.model), fast: pick(names.fast), review: names.review === undefined ? undefined : pick(names.review) } };
  }

  /** Whether every model a run was minted with is free; undefined for a run minted before run_models. */
  async allFree(runId: string): Promise<boolean | undefined> {
    const rows = await this.db.select({ free: llmModelPrices.free }).from(runModels).innerJoin(llmModelPrices, eq(llmModelPrices.id, runModels.priceId)).where(eq(runModels.runId, runId));
    return rows.length === 0 ? undefined : rows.every((row) => row.free);
  }
}
