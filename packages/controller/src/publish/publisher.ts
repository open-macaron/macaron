import { Inject, Injectable, Logger } from "@nestjs/common";
import { type RepoConfig, RunContext, runnerFor } from "@open-macaron/contracts";
import { z } from "zod";
import { describeError } from "../common/errors.ts";
import type { UsdMicros } from "../common/money.ts";
import { APP_ENV, type AppEnv } from "../config/env.ts";
import { BotIdentity } from "../github/bot-identity.ts";
import { repoRef } from "../github/repo-ref.ts";
import type { RunRecord, ThreadRecord } from "../runs/runs.repository.ts";
import { RunsRepository } from "../runs/runs.repository.ts";
import { runUrl } from "../runs/run-url.ts";
import { renderReview, withReviewCost } from "../review/render.ts";
import type { RuleResult } from "@open-macaron/review";
import { Route, type Subject, subjectOfRun } from "../routing/routes.ts";
import { EvidenceHost } from "./evidence-host.ts";
import { KnowledgeProposer } from "../knowledge/knowledge-proposer.ts";
import { ForkCommitter } from "./fork-committer.ts";
import { ForkRegistry } from "./fork-registry.ts";
import type { Publishable } from "./gate.ts";
import { type CostRow, type LoopState, renderCostTable, resolveAttachments, runFooter, sanitize, spentLine, statusHeader, upsertCostSection, withSpentLine } from "./markdown.ts";
import { ReactionTargets } from "./reaction-targets.ts";
import { CannotPost, UpstreamWriter } from "./upstream-writer.ts";

export interface PublishInput {
  readonly run: RunRecord;
  readonly thread: ThreadRecord;
  readonly config: RepoConfig;
  readonly publishable: Publishable;
  readonly runUrl: string;
}

/** The review id stored as the `review` effect's external id. */
const ReviewId = z.coerce.number().int().positive();
const CommentId = z.coerce.number().int().positive();
/** Effect kind holding a loop's status comment id. */
const STATUS_EFFECT = "status";
/** Effect kind holding a loop's answer comment id: in compact mode, the comment whose spent line settlement updates. */
const MESSAGE_EFFECT = "message";

/** What the status header reads from a stored context; contexts stored before these fields get their defaults. */
const HeaderContext = z.object({ platform: RunContext.shape.platform, knowledge: RunContext.shape.knowledge });


function loopState(status: RunRecord["status"]): LoopState {
  switch (status) {
    case "pending":
    case "dispatched":
    case "running":
      return "running";
    case "completed":
    case "failed":
    case "aborted":
      return status;
  }
}

export interface FailureInput {
  readonly run: RunRecord;
  readonly thread: ThreadRecord;
  readonly reason: string;
  readonly runUrl: string | null;
}

/**
 * Turns a gated run result into GitHub writes, each at most once (RunsRepository.once), in an
 * order that keeps the thread readable: commit → PR → threaded replies → message → status → cost.
 */
@Injectable()
export class Publisher {
  private readonly logger = new Logger(Publisher.name);

  constructor(
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly runs: RunsRepository,
    private readonly committer: ForkCommitter,
    private readonly writer: UpstreamWriter,
    private readonly bot: BotIdentity,
    private readonly reactions: ReactionTargets,
    private readonly evidence: EvidenceHost,
    private readonly proposer: KnowledgeProposer,
    private readonly forks: ForkRegistry,
  ) {}

  async publish(input: PublishInput): Promise<void> {
    if (input.publishable.review !== undefined) return this.publishReview(input, input.publishable.review);
    const { run, config, publishable } = input;
    let thread = input.thread;
    // Everything answers where the request was made (the run's subject).
    const subject = subjectOfRun(run, thread);
    const supersedes = run.route === null ? undefined : Route.parse(run.route).supersedes;
    const context = run.context;
    const upstream = repoRef(thread.repo);
    const mentions = participants(context);
    // Media first: the texts below reference them by URL (posting those texts makes them public).
    const fork = await this.forks.require(thread.repo);
    const attachmentUrls = await this.evidence.publish(fork, thread, run, publishable.attachments);
    const clean = (body: string) => sanitize(resolveAttachments(body, attachmentUrls), mentions);
    const result = publishable.result;

    if (result.action === "commit" && publishable.changes !== undefined) {
      const changes = publishable.changes;
      await this.runs.once(thread.id, run.loop, "commit", async () => {
        const base = await this.writer.defaultBranch(upstream);
        await this.committer.ensureBranch(fork, context.branch, context.baseSha, base.name);
        return this.committer.commit(fork, context.branch, context.baseSha, changes, this.commitMessage(input), this.bot.identity);
      });
      // A fresh attempt opens its own pull request, then closes the one it supersedes.
      if (thread.prNumber === null || supersedes !== undefined) {
        const prNumber = await this.runs.once(thread.id, run.loop, "pr", async () => {
          const base = await this.writer.defaultBranch(upstream);
          const title = result.pr?.title ?? result.summary.slice(0, 120);
          const text = clean(result.pr?.body ?? result.summary);
          // Link the issue unless the agent already did (e.g. "Closes #12").
          const mentionsIssue = new RegExp(`#${String(thread.number)}\\b`).test(text);
          const reference = thread.kind === "issue" && !mentionsIssue ? `\n\nRelated to #${String(thread.number)}.` : "";
          const body = `${text}${reference}`;
          return this.writer.openPullRequest(upstream, `${fork.owner}:${context.branch}`, base.name, title, body, config.draftPr);
        });
        if (typeof prNumber === "number") {
          await this.runs.updateThread(thread.id, { prNumber, branch: context.branch });
          thread = { ...thread, prNumber, branch: context.branch };
          if (supersedes !== undefined) {
            await this.post(() => this.runs.once(thread.id, run.loop, "supersede", () => this.writer.closePullRequest(upstream, supersedes, `Superseded by #${String(prNumber)}.`).then(() => supersedes)));
          }
        }
      }
    }

    // Threaded replies on review comments; issue comments can't be threaded, they go in the message.
    const reviewIds = new Set(context.reviewComments.map((comment) => comment.id));
    const quoted: string[] = [];
    for (const reply of result.replies) {
      if (reviewIds.has(reply.inReplyTo) && thread.prNumber !== null) {
        const prNumber = thread.prNumber;
        await this.post(() => this.runs.once(thread.id, run.loop, `reply:${String(reply.inReplyTo)}`, () => this.writer.replyToReviewComment(upstream, prNumber, reply.inReplyTo, clean(reply.body))));
      } else {
        const source = context.thread.find((comment) => comment.id === reply.inReplyTo);
        quoted.push(`> @${source?.author ?? "someone"} wrote:\n> ${(source?.body ?? "").split("\n").slice(0, 3).join("\n> ")}\n\n${reply.body}`);
      }
    }

    // Before the answer: in compact mode, the answer is what says where the lessons went.
    const proposed = run.mode === "retro" && result.learnings.length > 0 ? await this.proposeLessons(input) : "";
    const message = [result.message, ...quoted].filter((part): part is string => part !== undefined && part.length > 0).join("\n\n---\n\n");
    if (message.length > 0) {
      const body = config.compact ? `${clean(message)}${proposed}\n\n${await this.footer(thread, subject, run, config, input.runUrl)}` : clean(message);
      await this.post(() => this.runs.once(thread.id, run.loop, MESSAGE_EFFECT, () => this.writer.comment(upstream, subject.number, body)));
    }

    // Compact mode: the answer is the only comment; a run with nothing to say gets its summary as one.
    if (!config.compact || message.length === 0) await this.updateStatus(thread, subject, run, `✅ ${clean(result.summary)}${proposed}`, input.runUrl, config);
    await this.updateCostTable(thread);
    await this.reactions.finish(thread.id, run.loop, upstream, "+1");
  }

  /**
   * A `remember:` run's learnings, proposed to open-macaron/knowledge once per loop; learnings of
   * other runs are ignored. Returns the status comment's line about it. A failure there doesn't undo
   * the run: the status says so.
   */
  private async proposeLessons(input: PublishInput): Promise<string> {
    const { run, thread, config, publishable } = input;
    try {
      const urls =
        (await this.runs.once(thread.id, run.loop, "knowledge", async () => {
          const proposed = await this.proposer.propose({ context: run.context, config, learnings: publishable.result.learnings, runUrl: input.runUrl, runId: run.id });
          return proposed.join(" ");
        })) ?? (await this.runs.effect(thread.id, run.loop, "knowledge"));
      return urls === null || urls === undefined || urls === "" ? "" : `\n\nProposed to open-macaron/knowledge: ${urls.split(" ").join(", ")}`;
    } catch (error: unknown) {
      this.logger.error(`proposing the lessons of run ${run.id} failed: ${describeError(error)}`);
      return "\n\n⚠️ The lessons couldn't be proposed to open-macaron/knowledge; maintainers have been notified.";
    }
  }

  /** The run failed or was refused: say so briefly in the status comment, react 😕. */
  async reportFailure(input: FailureInput): Promise<void> {
    const upstream = repoRef(input.thread.repo);
    const retry = `Comment \`@${this.bot.identity.login} retry\` to run this loop again.`;
    await this.updateStatus(input.thread, subjectOfRun(input.run, input.thread), input.run, `😕 ${input.reason}\n\n${retry}`, input.runUrl);
    await this.updateCostTable(input.thread);
    await this.reactions.finish(input.thread.id, input.run.loop, upstream, "confused");
  }

  /** A run was dispatched: the status comment (unless compact: 👀 says it) and the PR's table show it, with its link, right away. */
  async reportStarted(thread: ThreadRecord, run: RunRecord, runUrl: string | null, config: RepoConfig): Promise<void> {
    if (!config.compact) await this.updateStatus(thread, subjectOfRun(run, thread), run, "⏳ Working on it.", runUrl, config);
    await this.updateCostTable(thread);
  }

  /** Called when a loop's cost is settled: the PR's cost table and the run's status comment, or its compact answer, pick up the final number. */
  async refreshCost(thread: ThreadRecord, run: RunRecord): Promise<void> {
    await this.updateCostTable(thread);
    const commentId = (await this.commentId(thread, run, STATUS_EFFECT)) ?? (await this.commentId(thread, run, MESSAGE_EFFECT));
    if (commentId === undefined) return;
    const upstream = repoRef(thread.repo);
    const line = spentLine(...(await this.spent(thread)));
    await this.post(async () => {
      const body = await this.writer.commentBody(upstream, commentId);
      const updated = withSpentLine(body, line);
      if (updated !== body) await this.writer.updateComment(upstream, commentId, updated);
    });
  }

  /** What the thread has cost so far, whether a loop is still settling, and its runs' tokens once any is recorded. */
  private async spent(thread: ThreadRecord): Promise<[number, boolean, number | undefined]> {
    const loops = await this.runs.loops(thread.id);
    const counted = loops.flatMap((loop) => (loop.tokensUsed === null ? [] : [loop.tokensUsed]));
    return [
      loops.reduce((total, loop) => total + (loop.costMicros ?? 0), 0),
      loops.some((loop) => loop.settledAt === null),
      counted.length === 0 ? undefined : counted.reduce((total, tokens) => total + tokens, 0),
    ];
  }

  /** A review run's cost is settled: its review shows the amount instead of ⏳. */
  async refreshReviewCost(thread: ThreadRecord, run: RunRecord, costMicros: UsdMicros): Promise<void> {
    const review = run.context.review;
    const reviewId = ReviewId.safeParse(await this.runs.effect(thread.id, run.loop, "review"));
    if (review === undefined || !reviewId.success) return;
    const upstream = repoRef(thread.repo);
    const { body, nodeId } = await this.writer.review(upstream, review.pull, reviewId.data);
    const updated = withReviewCost(body, costMicros);
    if (updated !== undefined && updated !== body) await this.post(() => this.writer.updateReview(nodeId, updated));
  }

  /**
   * A review run: one GitHub review (table + inline comments) on the commit that was checked, once.
   * A full review's verify answer comes first, its media hosted like a reply's. If GitHub refuses an
   * inline comment (a line outside its diff view), the review is posted without them: the table
   * carries the same evidence.
   */
  private async publishReview(input: PublishInput, results: readonly RuleResult[]): Promise<void> {
    const { run, thread, config, publishable } = input;
    const review = run.context.review;
    if (review === undefined) throw new Error(`run ${run.id} has review results but no review context`);
    const upstream = repoRef(thread.repo);
    const message = publishable.result.message;
    let answer: string | undefined;
    if (message !== undefined && message.length > 0) {
      // Media first: the answer references them by URL (posting the review makes them public).
      const attachmentUrls = await this.evidence.publish(await this.forks.require(thread.repo), thread, run, publishable.attachments);
      answer = sanitize(resolveAttachments(message, attachmentUrls), participants(run.context));
    }
    const { body, comments } = renderReview(
      results,
      {
        repo: thread.repo,
        headSha: review.headSha,
        knowledgeCommit: review.knowledgeCommit,
        loop: run.loop,
        runner: runnerFor(config, HeaderContext.parse(run.context).platform),
        model: run.model,
        ruleModel: review.model,
        ghRunId: run.ghRunId,
        runUrl: input.runUrl,
        costMicros: null,
        knowledge: config.knowledge,
      },
      answer,
    );
    await this.post(() =>
      this.runs.once(thread.id, run.loop, "review", async () => {
        try {
          return await this.writer.createReview(upstream, review.pull, review.headSha, body, comments);
        } catch (error: unknown) {
          if (!(error instanceof CannotPost) || error.status !== 422 || comments.length === 0) throw error;
          this.logger.warn(`review on ${thread.repo}#${String(review.pull)}: inline comments refused, posting the table alone`);
          return this.writer.createReview(upstream, review.pull, review.headSha, body, []);
        }
      }),
    );
    const count = (outcome: RuleResult["outcome"]) => String(results.filter((result) => result.outcome === outcome).length);
    // Compact mode: the review is the answer, its footer says the rest.
    if (!config.compact) {
      const rules = `❌ ${count("violation")} · ⚠️ ${count("warning")} · ✅ ${count("valid")} · ➖ ${count("ignored")}`;
      const status = answer === undefined ? `✅ Review posted: ${rules}.` : `✅ Review posted. ${sanitize(publishable.result.summary, participants(run.context))}\n\nRules: ${rules}.`;
      await this.updateStatus(thread, subjectOfRun(run, thread), run, status, input.runUrl, config);
    }
    await this.updateCostTable(thread);
    await this.reactions.finish(thread.id, run.loop, upstream, "+1");
  }

  /** No run happened (a route, caps, pause): a reply where it was asked, 😕. */
  async reportRefusal(thread: ThreadRecord, subject: Subject, reason: string): Promise<void> {
    const upstream = repoRef(thread.repo);
    // Refusals quote what users chose (a key's name): no mention may come out of them.
    await this.post(() => this.writer.comment(upstream, subject.number, `**macaron-bot** · not started\n\n😕 ${sanitize(reason, new Set())}`));
    await this.reactions.finish(thread.id, thread.loops + 1, upstream, "confused");
  }

  private commitMessage(input: PublishInput): string {
    const { run, config, publishable } = input;
    const identity = this.bot.identity;
    const lines = [publishable.result.commitMessage ?? publishable.result.summary, "", `macaron-bot loop ${String(run.loop)} (${run.mode}): ${input.runUrl}`];
    if (config.contribution.dco) lines.push("", `Signed-off-by: ${identity.login} <${identity.email}>`);
    return lines.join("\n");
  }

  /**
   * Each loop has its own status comment, posted where the request was made, right after it:
   * created when the run starts, edited as it ends. Earlier loops' comments are never touched.
   * Compact (`config.compact`): no header, the outcome and the run's footer. Without a config (a
   * failure once the repository left the configuration), the full status.
   */
  private async updateStatus(thread: ThreadRecord, subject: Subject, run: RunRecord, outcome: string, runUrl: string | null, config?: RepoConfig): Promise<void> {
    const body =
      config?.compact === true
        ? `${outcome}\n\n${await this.footer(thread, subject, run, config, runUrl)}`
        : [
            statusHeader({ loop: run.loop, mode: run.mode, model: run.model, runUrl, ...HeaderContext.parse(run.context) }),
            "",
            outcome,
            ...workContinues(thread, subject).flatMap((line) => ["", line]),
            "",
            spentLine(...(await this.spent(thread))),
          ].join("\n");
    const upstream = repoRef(thread.repo);
    await this.post(async () => {
      const created = await this.runs.once(thread.id, run.loop, STATUS_EFFECT, () => this.writer.comment(upstream, subject.number, body));
      if (created !== undefined) return;
      const commentId = await this.commentId(thread, run, STATUS_EFFECT);
      if (commentId !== undefined) await this.writer.updateComment(upstream, commentId, body);
    });
  }

  /**
   * A compact answer's tail: where work continues, part of the answer (the pull request is often what
   * the reader came for), then the footer with the run, its runner and model, and the thread's spending.
   */
  private async footer(thread: ThreadRecord, subject: Subject, run: RunRecord, config: RepoConfig, runUrl: string | null): Promise<string> {
    const header = { loop: run.loop, mode: run.mode, model: run.model, runUrl, ...HeaderContext.parse(run.context) };
    const footer = runFooter({ ...header, runner: runnerFor(config, header.platform), ghRunId: run.ghRunId }, spentLine(...(await this.spent(thread))));
    return [...workContinues(thread, subject), footer].join("\n\n");
  }

  /** A loop's comment stored under `effect`, once created. */
  private async commentId(thread: ThreadRecord, run: RunRecord, effect: typeof STATUS_EFFECT | typeof MESSAGE_EFFECT): Promise<number | undefined> {
    const id = CommentId.safeParse(await this.runs.effect(thread.id, run.loop, effect));
    return id.success ? id.data : undefined;
  }

  private async updateCostTable(thread: ThreadRecord): Promise<void> {
    if (thread.prNumber === null) return;
    const upstream = repoRef(thread.repo);
    const loops = await this.runs.loops(thread.id);
    const rows: CostRow[] = loops.map((loop) => ({
      loop: loop.loop,
      state: loopState(loop.status),
      trigger: `${loop.context.trigger.kind} by @${loop.context.trigger.author}`,
      mode: loop.mode,
      model: loop.model,
      costMicros: loop.costMicros,
      runUrl: runUrl(this.env, loop.ghRunId),
    }));
    const prNumber = thread.prNumber;
    await this.post(async () => {
      const body = await this.writer.pullBody(upstream, prNumber);
      await this.writer.setPullBody(upstream, prNumber, upsertCostSection(body, renderCostTable(rows, 0, 0)));
    });
  }

  /** Locked threads and interaction limits are expected: log and move on, never retry. */
  private async post(write: () => Promise<unknown>): Promise<void> {
    try {
      await write();
    } catch (error: unknown) {
      if (!(error instanceof CannotPost)) throw error;
      this.logger.warn(`cannot post: ${describeError(error)}`);
    }
  }
}

/** Answering on an issue whose work moved to a pull request: the line that says so. */
function workContinues(thread: ThreadRecord, subject: Subject): string[] {
  return subject.kind === "issue" && thread.prNumber !== null && thread.kind === "issue" ? [`Work continues in #${String(thread.prNumber)}.`] : [];
}

/** Logins that may be @mentioned in what we post: the people already in the conversation. */
function participants(context: RunContext): Set<string> {
  return new Set([context.trigger.author, ...context.thread.map((comment) => comment.author), ...context.reviewComments.map((comment) => comment.author)]);
}
