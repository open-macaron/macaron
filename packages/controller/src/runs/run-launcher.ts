import { randomBytes } from "node:crypto";
import { Inject, Injectable, Logger } from "@nestjs/common";
import {
  type BootstrapResponse,
  DispatchInputs,
  fullEnvironmentModes,
  type Mode,
  ruleReviewModes,
  type Platform,
  type RepoConfig,
  runnerFor,
  type RunContext,
  Ticket,
} from "@open-macaron/contracts";
import { z } from "zod";
import { type Asker, capabilityRefusal } from "../accounts/access.ts";
import { keyDeletedMeanwhile, MonthlyCapService, monthStart } from "../accounts/monthly-cap.service.ts";
import { UsersService } from "../accounts/users.service.ts";
import { type ChosenKey, LlmKeysService } from "../keys/llm-keys.service.ts";
import { violates } from "../db/constraint.ts";
import { type ModelNames, ModelPreferencesService } from "../keys/model-preferences.service.ts";
import { BudgetService, type RunKeyRef } from "../budget/budget.service.ts";
import { keyRunModels, RunModelResolver, runModelRows } from "../catalog/run-model-resolver.ts";
import type { Route } from "../routing/routes.ts";
import { decideSettlement, SETTLE_RECHECK_MS } from "../budget/settlement.ts";
import { Clock } from "../common/clock.ts";
import { describeError } from "../common/errors.ts";
import { toMicros, type UsdMicros } from "../common/money.ts";
import { APP_ENV, type AppEnv } from "../config/env.ts";
import { RepoConfigService } from "../config/repo-config.service.ts";
import { GH_ORG, type GitHub } from "../github/github.ts";
import { Jobs } from "../jobs/jobs.ts";
import { fullName, repoRef } from "../github/repo-ref.ts";
import { gate } from "../publish/gate.ts";
import { ForkRegistry } from "../publish/fork-registry.ts";
import { Publisher } from "../publish/publisher.ts";
import { PullDiffReader } from "../review/pull-diff.ts";
import { ArtifactDownloader, ArtifactInvalid, readArtifact } from "./artifact.ts";
import { OidcVerifier } from "./oidc-verifier.ts";
import { runLimitTokens, runLimitUsd, tokenBudgetExhausted } from "./run-limit.ts";
import { runUrl } from "./run-url.ts";
import { type LedgerAttribution, type RunRecord, RunsRepository, type ThreadRecord } from "./runs.repository.ts";

export interface LaunchRequest {
  readonly config: RepoConfig;
  readonly thread: ThreadRecord;
  /** What the run does, and where it answers: stored on the run, followed until it is published. */
  readonly route: Route;
  readonly context: RunContext;
  /** GitHub id of who asked for the run: whose usage it is. */
  readonly triggerGithubId: number | null;
}

export type LaunchOutcome =
  | { readonly kind: "launched"; readonly run: RunRecord }
  /** Minting its key or dispatching it failed: the run is closed and the failure posted, `retry` runs it again. */
  | { readonly kind: "failed"; readonly run: RunRecord }
  | { readonly kind: "queued"; readonly reason: string }
  | { readonly kind: "refused"; readonly reason: string };

/** A finished run asking for a follow-up run in another mode. */
export interface Escalation {
  readonly thread: ThreadRecord;
  readonly from: RunRecord;
  readonly mode: Mode;
  /** Where the run asked the follow-up to go; the escalating run's platform when undefined. */
  readonly platform: Platform | undefined;
}

const DispatchDetails = z.object({ workflow_run_id: z.int().positive() });

/** Keys outlive the job by this margin before Bifrost expires them on its own. */
export const KEY_GRACE_MINUTES = 15;

/** The run's key, if it got one. */
function keyOf(run: RunRecord): RunKeyRef | undefined {
  return run.keyHash === null ? undefined : { hash: run.keyHash };
}

/**
 * A full review's rule sessions run on the payer's review model, named in the context (and allowed
 * by the key, `keyRunModels`) when it isn't the run's.
 */
export function withRuleModel(context: RunContext, mode: Mode, models: ModelNames): RunContext {
  const { review } = context;
  if (mode !== "full_review" || review === undefined || models.reviewModel === models.model) return context;
  return { ...context, review: { ...review, model: models.reviewModel } };
}

/**
 * A run's whole life: launch (caps → key → dispatch), bootstrap (OIDC → one-time key hand-over),
 * completion (settle cost → artifact → Gate → publish) and abort. Every money decision is here.
 */
@Injectable()
export class RunLauncher {
  private readonly logger = new Logger(RunLauncher.name);

  constructor(
    @Inject(APP_ENV) private readonly env: AppEnv,
    @Inject(GH_ORG) private readonly gh: GitHub,
    private readonly runs: RunsRepository,
    private readonly budget: BudgetService,
    private readonly config: RepoConfigService,
    private readonly oidc: OidcVerifier,
    private readonly artifacts: ArtifactDownloader,
    private readonly publisher: Publisher,
    private readonly diffs: PullDiffReader,
    private readonly jobs: Jobs,
    private readonly clock: Clock,
    private readonly users: UsersService,
    private readonly keys: LlmKeysService,
    private readonly preferences: ModelPreferencesService,
    private readonly caps: MonthlyCapService,
    private readonly forks: ForkRegistry,
    private readonly models: RunModelResolver,
  ) {}

  async launch(request: LaunchRequest): Promise<LaunchOutcome> {
    const checked = await this.check(request);
    if ("outcome" in checked) return checked.outcome;
    const { payer, llmKey } = checked;
    const settings = this.settings;
    const { config, thread, route } = request;
    const mode = route.mode;
    // The payer's picks come first: one no longer offered refuses the run.
    const chosen = await this.preferences.resolve(payer.userId, mode, config, settings);
    if ("refusal" in chosen) return { kind: "refused", reason: chosen.refusal };
    const names = chosen.models;
    const context = withRuleModel(request.context, mode, names);
    // The key's endpoint must offer them at a price: those prices are the run's.
    const priced = await this.models.forNames(llmKey.endpointId, { model: names.model, fast: names.fastModel, review: context.review?.model }, settings);
    if ("refusal" in priced) return { kind: "refused", reason: priced.refusal };
    const { models } = priced;
    const allowed = keyRunModels(models);
    const limitUsd = runLimitUsd(config, mode, context);
    const limitTokens = runLimitTokens(
      allowed.map((model) => model.name),
      (name) => {
        const price = allowed.find((model) => model.name === name)?.price;
        return price?.free === true ? price.maxRunTokens : undefined;
      },
    );
    // Runs on free models cost $0: their key's token cap bounds them instead, with the same words.
    const overTokens = limitTokens === undefined ? undefined : await this.caps.tokenRefusal(llmKey.id, limitTokens, settings);
    if (overTokens !== undefined) return { kind: "refused", reason: overTokens };
    // Last, as it unseals the key and asks the payer's endpoint: whoever asked pays, on their own key.
    const resolved = await this.keys.upstreamFor(payer.userId, llmKey, settings);
    if ("refusal" in resolved) return { kind: "refused", reason: resolved.refusal };
    const { upstream } = resolved;
    let run: RunRecord;
    try {
      run = await this.runs.createRun({
        threadId: thread.id,
        ticket: Ticket.parse(`t_${randomBytes(32).toString("base64url")}`),
        mode,
        harness: config.harness,
        model: names.model,
        fastModel: names.fastModel,
        context,
        route,
        limitMicros: toMicros(limitUsd),
        tokenLimit: limitTokens,
        triggerGithubId: request.triggerGithubId,
        payerId: payer.userId,
        llmKeyId: llmKey.id,
        models: runModelRows(models),
      });
    } catch (error: unknown) {
      // The key was deleted since it was chosen: refused, as if it had been before.
      if (violates(error, "runs_llm_key_id_llm_keys_id_fkey")) return { kind: "refused", reason: keyDeletedMeanwhile(settings) };
      throw error;
    }

    let key: RunKeyRef | undefined;
    let dispatched: RunRecord;
    try {
      const minted = await this.budget.mint(run.id, { usd: limitUsd, tokens: limitTokens }, config.timeoutMinutes + KEY_GRACE_MINUTES, allowed, upstream);
      key = minted;
      await this.keys.recordUse(payer.userId, run.id, llmKey, upstream);
      await this.runs.attachKey(run.id, minted);
      const ghRunId = await this.dispatch(run, config, context);
      await this.runs.markDispatched(run.id, ghRunId);
      this.logger.log(`run ${run.id} (${thread.repo}#${String(thread.number)} loop ${String(run.loop)} ${mode}) dispatched as ${String(ghRunId)}`);
      dispatched = { ...run, status: "dispatched", ghRunId, keyHash: minted.hash };
    } catch (error: unknown) {
      if (key !== undefined) await this.budget.revoke(key);
      // The key never reached a runner: nothing was spent.
      await this.runs.finish(run.id, { status: "failed", failure: `launch failed: ${describeError(error)}` }, this.clock.now());
      await this.runs.settle(run.id, 0, this.attribution(config), this.clock.now());
      this.logger.error(`launching run ${run.id} failed: ${describeError(error)}`);
      // Said, not retried: in compact mode 👀 would otherwise be all the asker ever sees. The error
      // stays in the logs: it may name an endpoint.
      try {
        await this.publisher.reportFailure({ run, thread, reason: "the run could not be started; maintainers have been notified", runUrl: null });
      } catch (reportError: unknown) {
        this.logger.warn(`reporting the failed launch of run ${run.id} failed: ${describeError(reportError)}`);
      }
      return { kind: "failed", run };
    }
    // The run is under way whatever happens to this progress note.
    try {
      await this.publisher.reportStarted(thread, dispatched, runUrl(this.env, dispatched.ghRunId), config);
    } catch (error: unknown) {
      this.logger.warn(`reporting the start of run ${run.id} failed: ${describeError(error)}`);
    }
    return { kind: "launched", run: dispatched };
  }

  /** POST /v1/bootstrap: the only way a key leaves the controller. */
  async bootstrap(oidcToken: string, ticket: Ticket): Promise<BootstrapResponse> {
    const verified = await this.oidc.verify(oidcToken);
    const { key, run } = await this.runs.redeem(ticket, verified.runId, this.clock.now());
    this.logger.log(`run ${run.id} bootstrapped by workflow run ${String(verified.runId)}`);
    const config = this.config.repo(run.context.repo);
    return {
      // The fast model fixed at launch: the key's allowlist was built from it, whatever the config says now.
      llm: { baseUrl: this.budget.baseUrl, key, fastModel: run.fastModel ?? run.model },
      harness: config?.harness ?? "claude",
      model: run.model,
      context: run.context,
    };
  }

  /** workflow_run completed (webhook or reconcile). Idempotent. Returns the escalation the run asked for, if any. */
  async complete(ghRunId: number, conclusion: string | null): Promise<Escalation | undefined> {
    const run = await this.runs.byGhRunId(ghRunId);
    if (run?.finishedAt !== null) return undefined;
    const thread = await this.runs.threadById(run.threadId);
    const config = this.config.repo(thread.repo);
    const url = runUrl(this.env, ghRunId);

    // Spending stops now; the cost is settled in the background once Bifrost has reported it.
    await this.stopSpending(run);

    const fail = async (reason: string): Promise<Escalation | undefined> => {
      const closed = await this.runs.finish(run.id, { status: "failed", failure: reason }, this.clock.now());
      if (closed) await this.publisher.reportFailure({ run, thread, reason, runUrl: url });
      return undefined;
    };

    if (conclusion !== "success") return fail(await this.namingExhaustedTokens(run, `the run ended with "${conclusion ?? "unknown"}"`));
    if (config === undefined) return fail("the repository is no longer in the trusted configuration");

    let artifact;
    try {
      const zip = await this.artifacts.download(ghRunId);
      if (zip === undefined) return await fail("the run produced no result");
      artifact = readArtifact(zip);
    } catch (error: unknown) {
      if (error instanceof ArtifactInvalid) return fail(`the run's result was unreadable: ${error.message}`);
      throw error;
    }

    // Reviews: the diff comes from GitHub at the reviewed commit, never from the run.
    const review = ruleReviewModes.has(run.mode) ? run.context.review : undefined;
    const diff = review === undefined ? undefined : await this.diffs.read(run.context.repo, review.baseSha, review.headSha);
    const verdict = await gate({ mode: run.mode, context: run.context, result: artifact.result, changes: artifact.changes, media: artifact.media, diff });
    if (!verdict.ok) {
      this.logger.warn(`run ${run.id} refused by the Gate: ${verdict.violations.join("; ")}`);
      return fail(`the result was refused by policy (${verdict.violations.slice(0, 3).join("; ")})`);
    }

    const closed = await this.runs.finish(run.id, { status: "completed", failure: null }, this.clock.now());
    if (!closed) return undefined;
    try {
      await this.publisher.publish({ run, thread, config, publishable: verdict.publishable, runUrl: url ?? "" });
    } catch (error: unknown) {
      this.logger.error(`publishing run ${run.id} failed: ${describeError(error)}`);
      await this.publisher.reportFailure({ run, thread, reason: "publishing the result failed; maintainers have been notified", runUrl: url });
      return undefined;
    }
    const { result } = verdict.publishable;
    if (result.action !== "escalate" || result.escalateTo === undefined) return undefined;
    return { thread: await this.runs.threadById(thread.id), from: run, mode: result.escalateTo, platform: result.escalateOn };
  }

  /** /stop, watchdog, timeout: spending stops now, then the workflow is cancelled. */
  async abort(run: RunRecord, reason: string): Promise<void> {
    const thread = await this.runs.threadById(run.threadId);
    await this.stopSpending(run);
    if (run.ghRunId !== null) {
      await this.gh.rest.actions.cancelWorkflowRun({ ...repoRef(this.env.RUNNER_REPO), run_id: run.ghRunId }).catch((error: unknown) => {
        this.logger.warn(`cancelling workflow run ${String(run.ghRunId)} failed: ${describeError(error)}`);
      });
    }
    const closed = await this.runs.finish(run.id, { status: "aborted", failure: reason }, this.clock.now());
    if (closed) await this.publisher.reportFailure({ run, thread, reason, runUrl: runUrl(this.env, run.ghRunId) });
  }

  /**
   * settle-cost job: reads the frozen key's usage and either records the final cost (ledger, key
   * deleted, cost table refreshed) or reschedules itself with this reading (see decideSettlement).
   */
  async settle(runId: string, previousMicros: UsdMicros | undefined): Promise<void> {
    const run = await this.runs.byId(runId);
    if (run.settledAt !== null) return;
    const now = this.clock.now();
    const since = new Date(run.createdAt.getTime() - 5 * 60_000);
    const key = keyOf(run);
    const observedMicros: UsdMicros = key === undefined ? 0 : await this.budget.usage(key, since);
    const decision = decideSettlement({
      redeemed: run.redeemedAt !== null,
      // What the run was minted with; a run from before run_models waits for its reading instead.
      allModelsFree: (await this.models.allFree(run.id)) ?? false,
      observedMicros,
      previousMicros,
      sinceFinishMs: now.getTime() - (run.finishedAt ?? run.createdAt).getTime(),
    });
    if (decision.kind === "recheck") {
      await this.jobs.settleCost(run.id, SETTLE_RECHECK_MS, decision.observedMicros);
      return;
    }
    const thread = await this.runs.threadById(run.threadId);
    const config = this.config.repo(thread.repo);
    const attribution = config === undefined ? { repo: thread.repo, org: "unknown" } : this.attribution(config);
    // Read before the key is revoked: every run's tokens are kept, a free one's being all it shows.
    const tokens = key === undefined ? undefined : await this.budget.tokenUsage(key);
    if (await this.runs.settle(run.id, decision.costMicros, attribution, now, tokens?.used ?? null)) {
      this.logger.log(`run ${run.id} cost ${String(decision.costMicros)} µ$`);
      if (key !== undefined) await this.budget.revoke(key);
      const current = await this.runs.threadById(thread.id);
      await this.publisher.refreshCost(current, run);
      if (ruleReviewModes.has(run.mode)) await this.publisher.refreshReviewCost(current, run, decision.costMicros);
    }
  }

  /** Freezes the run's key and schedules its settlement once Bifrost's usage has caught up. */
  private async stopSpending(run: RunRecord): Promise<void> {
    const key = keyOf(run);
    if (key !== undefined) await this.budget.freeze(key);
    await this.jobs.settleCost(run.id, key === undefined ? 0 : this.budget.usageLagMs);
  }

  /** The watchdog's words for a run that outlived its timeout: an exhausted token budget names itself. */
  timeoutReason(run: RunRecord): Promise<string> {
    return this.namingExhaustedTokens(run, "the run timed out");
  }

  /**
   * `reason`, and the token budget when the run's key reached its cap: Bifrost refuses requests
   * over it with 429, so a run that died of it says so instead of a bare conclusion.
   */
  private async namingExhaustedTokens(run: RunRecord, reason: string): Promise<string> {
    const key = keyOf(run);
    const exhausted = key === undefined ? undefined : tokenBudgetExhausted(await this.budget.tokenUsage(key));
    return exhausted === undefined ? reason : `${reason}: ${exhausted}`;
  }

  /** The key page, which refusals about keys and caps link to. */
  private get settings(): string {
    return `${this.env.PUBLIC_URL}/settings/key`;
  }

  /** Who pays for the run and on which of their keys, or why it doesn't start now. */
  private async check(request: LaunchRequest): Promise<{ readonly payer: Asker; readonly llmKey: ChosenKey } | { readonly outcome: LaunchOutcome }> {
    const refused = (reason: string): { readonly outcome: LaunchOutcome } => ({ outcome: { kind: "refused", reason } });
    const { config, thread } = request;
    const mode = request.route.mode;
    if (!this.env.MACARON_ENABLED) return refused("the bot is paused by its maintainers");
    // The run is for an account (whoever asked, or for escalations and retries, whoever asked first),
    // which must hold the capability its mode needs, and pays for it.
    const asker = request.triggerGithubId === null ? undefined : await this.users.asker(request.triggerGithubId);
    const forbidden = capabilityRefusal(asker, mode, this.env.PUBLIC_URL);
    if (forbidden !== undefined || asker === undefined) return refused(forbidden ?? "this needs an account on macaron");

    const limit = toMicros(runLimitUsd(config, mode, request.context));
    const caps = config.caps;
    if (mode === "address_review" && thread.loops >= caps.reviewLoops) {
      return refused(`this thread reached its limit of ${String(caps.reviewLoops)} review loops`);
    }
    if ((await this.runs.spentOnThread(thread.id)) + (await this.runs.reservedMicros({ threadId: thread.id })) + limit > toMicros(caps.perThreadUsd)) {
      return refused("this thread reached its budget");
    }
    const now = this.clock.now();
    const repoCommitted = (await this.runs.spentOnRepoSince(thread.repo, monthStart(now))) + (await this.runs.reservedMicros({ repo: thread.repo }));
    if (repoCommitted + limit > toMicros(caps.perRepoMonthUsd)) return refused("this repository reached its monthly budget");

    const settings = this.settings;
    const chosen = await this.keys.keyFor(asker.userId, thread.repo, settings);
    if ("refusal" in chosen) return refused(chosen.refusal);
    const overCap = await this.caps.refusal(chosen.key.id, limit, settings);
    if (overCap !== undefined) return refused(overCap);
    if ((await this.runs.activeCount()) >= this.config.snapshot.global.concurrency.global) {
      return { outcome: { kind: "queued", reason: "all runners are busy" } };
    }
    return { payer: asker, llmKey: chosen.key };
  }

  private async dispatch(run: RunRecord, config: RepoConfig, context: RunContext): Promise<number> {
    const runsOn = runnerFor(config, context.platform);
    if (runsOn === undefined) throw new Error(`${context.platform} isn't enabled for ${config.repo}`);
    const inputs = DispatchInputs.parse({
      ticket: run.ticket,
      repo: context.repo,
      "base-sha": context.baseSha,
      fork: fullName(await this.forks.require(config.repo)),
      branch: context.branch,
      "env-json": JSON.stringify(config.environment),
      "runs-on": runsOn,
      "timeout-minutes": String(config.timeoutMinutes),
      "full-environment": String(fullEnvironmentModes.has(run.mode)),
      harness: config.harness,
      "controller-url": this.env.PUBLIC_URL,
    });
    const response = await this.gh.rest.actions.createWorkflowDispatch({
      ...repoRef(this.env.RUNNER_REPO),
      workflow_id: this.env.RUNNER_WORKFLOW,
      ref: "main",
      inputs,
      return_run_details: true,
    });
    // Octokit's method types predate `return_run_details` (they only know the 204 reply): validate at runtime.
    const details = DispatchDetails.safeParse(response.data);
    if (!details.success) throw new Error(`workflow dispatch returned ${String(response.status)} without run details`);
    return details.data.workflow_run_id;
  }

  private attribution(config: RepoConfig): LedgerAttribution {
    return { repo: config.repo, org: config.org };
  }
}
