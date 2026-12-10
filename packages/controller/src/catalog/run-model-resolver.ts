import { Injectable } from "@nestjs/common";
import { InjectDrizzle } from "@nestjs/drizzle";
import type { Mode, ModelPrice } from "@open-macaron/contracts";
import { and, eq, inArray } from "drizzle-orm";
import { keyDeletedMeanwhile } from "../accounts/monthly-cap.service.ts";
import type { Db } from "../db/db.module.ts";
import { llmEndpointModels, llmEndpoints, llmKeyModeModels, llmKeys, llmModelPrices, runModels } from "../db/schema.ts";
import type { ChosenKey } from "../keys/llm-keys.service.ts";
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

/** The models a run uses, by name, as the run record and its context name them. */
export interface ModelNames {
  readonly model: string;
  readonly fastModel: string;
  /** What checks the knowledge rules: a review's `model`, and a full review's rule sessions. */
  readonly reviewModel: string;
}

/** A run's models by name, for its record and context. */
export function modelNames(models: RunModels): ModelNames {
  return { model: models.model.name, fastModel: models.fast.name, reviewModel: models.review?.name ?? models.model.name };
}

const ROLE_NAMES: Readonly<Record<RunModelRole, string>> = { model: "model", fast: "fast model", review: "review model" };

/** A model a run needs: its id, null when nothing names one; `picked` says who picked it, undefined for the endpoint's default. */
interface Wanted {
  readonly role: RunModelRole;
  readonly id: string | null;
  readonly picked: string | undefined;
}

/** A mode as users type it in a comment. */
function commandName(mode: Mode): string {
  return mode.replaceAll("_", "-");
}

/**
 * A run's models and their current prices: its key's picks, else its endpoint's defaults, each
 * offered at a price; and, for settlement, what a run was minted with.
 */
@Injectable()
export class RunModelResolver {
  constructor(@InjectDrizzle() private readonly db: Db) {}

  /**
   * The models a run of `mode` on `key` uses, or why it can't, in words for the thread (`settings`
   * is the key page's address). The model is the key's pick for the mode, else the key's model,
   * else the endpoint's default. A full review's rules are checked on the `review` pick, in rule
   * sessions of their own when it isn't the run's model. Only the models a run uses are checked.
   */
  async forKey(key: ChosenKey, mode: Mode, settings: string): Promise<{ readonly models: RunModels } | { readonly refusal: string }> {
    const [row] = await this.db
      .select({ picks: { model: llmKeys.modelId, fast: llmKeys.fastModelId }, endpoint: llmEndpoints })
      .from(llmKeys)
      .innerJoin(llmEndpoints, eq(llmEndpoints.id, llmKeys.endpointId))
      .where(eq(llmKeys.id, key.id));
    if (row === undefined) return { refusal: keyDeletedMeanwhile(settings) };
    const { picks, endpoint } = row;
    const checksRules = mode === "full_review";
    const modePicks = await this.db
      .select({ mode: llmKeyModeModels.mode, modelId: llmKeyModeModels.modelId })
      .from(llmKeyModeModels)
      .where(and(eq(llmKeyModeModels.keyId, key.id), inArray(llmKeyModeModels.mode, checksRules ? [mode, "review"] : [mode])));
    const modelFor = (forMode: Mode): Wanted => {
      const pick = modePicks.find((candidate) => candidate.mode === forMode);
      if (pick !== undefined) return { role: "model", id: pick.modelId, picked: `the model ${named} picks for ${commandName(forMode)}` };
      return { role: "model", id: picks.model ?? endpoint.defaultModelId, picked: picks.model === null ? undefined : `the model ${named} picks` };
    };
    const named = `your key "${key.name}"`;
    const wanted: Wanted[] = [modelFor(mode), { role: "fast", id: picks.fast ?? endpoint.defaultFastModelId, picked: picks.fast === null ? undefined : `the fast model ${named} picks` }];
    if (checksRules) wanted.push({ ...modelFor("review"), role: "review" });
    const missing = wanted.find((entry) => entry.id === null);
    if (missing !== undefined) return { refusal: `${endpoint.name} has no default ${ROLE_NAMES[missing.role]}, and ${named} picks none: pick its models on macaron (${settings})` };
    const ids = [...new Set(wanted.map((entry) => entry.id ?? ""))];
    const rows = await this.db
      .select({ model: llmEndpointModels, price: llmModelPrices })
      .from(llmEndpointModels)
      .leftJoin(llmModelPrices, eq(llmModelPrices.id, llmEndpointModels.priceId))
      .where(and(eq(llmEndpointModels.endpointId, endpoint.id), inArray(llmEndpointModels.id, ids)));
    const resolved = new Map<RunModelRole, RunModel>();
    for (const entry of wanted) {
      const found = rows.find((candidate) => candidate.model.id === entry.id);
      if (found === undefined || !found.model.offered || found.price === null) {
        const name = found?.model.name ?? "a model it no longer has";
        return {
          refusal:
            entry.picked !== undefined
              ? `${entry.picked} (${name}) isn't offered at a price any more: pick another on macaron (${settings})`
              : `${endpoint.name}'s default ${ROLE_NAMES[entry.role === "review" ? "model" : entry.role]} (${name}) isn't offered at a price: pick models for ${named} on macaron, or ask an administrator (${settings})`,
        };
      }
      resolved.set(entry.role, { id: found.model.id, name: found.model.name, upstreamId: found.model.upstreamId, priceId: found.price.id, price: toModelPrice(found.price) });
    }
    const model = resolved.get("model");
    const fast = resolved.get("fast");
    if (model === undefined || fast === undefined) throw new Error("a run's model or fast model wasn't resolved");
    const review = resolved.get("review");
    return { models: { model, fast, review: review !== undefined && review.id !== model.id ? review : undefined } };
  }

  /** Whether every model a run was minted with is free; undefined for a run minted before run_models. */
  async allFree(runId: string): Promise<boolean | undefined> {
    const rows = await this.db.select({ free: llmModelPrices.free }).from(runModels).innerJoin(llmModelPrices, eq(llmModelPrices.id, runModels.priceId)).where(eq(runModels.runId, runId));
    return rows.length === 0 ? undefined : rows.every((row) => row.free);
  }
}
