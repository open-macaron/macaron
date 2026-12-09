import { http, HttpResponse } from "msw";
import { setupServer } from "msw/node";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createGitHub } from "../../src/github/github.ts";
import { UpstreamWriter } from "../../src/publish/upstream-writer.ts";

const UPSTREAM = { owner: "org-x", repo: "repo-a" };
const REVIEW = { kind: "review", pull: 17, id: 44 } satisfies Parameters<UpstreamWriter["react"]>[1];
const GraphqlRequest = z.object({ query: z.string(), variables: z.object({ id: z.string(), content: z.string() }) });
const server = setupServer();

beforeAll(() => {
  server.listen({ onUnhandledFrame: "error" });
});
afterEach(() => {
  server.resetHandlers();
});
afterAll(() => {
  server.close();
});

/** The review's REST and GraphQL APIs, recording the mutations sent. */
function reviewApi(): z.infer<typeof GraphqlRequest>[] {
  const mutations: z.infer<typeof GraphqlRequest>[] = [];
  server.use(
    http.get("https://api.github.com/repos/org-x/repo-a/pulls/17/reviews/44", () => HttpResponse.json({ id: 44, body: "We are lacking unit tests", node_id: "PRR_44" })),
    http.post("https://api.github.com/graphql", async ({ request }) => {
      mutations.push(GraphqlRequest.parse(await request.json()));
      return HttpResponse.json({ data: { addReaction: { reaction: { databaseId: 99 } }, removeReaction: { clientMutationId: null } } });
    }),
  );
  return mutations;
}

const writer = () => new UpstreamWriter(createGitHub("test", "token", "2026-03-10", { throttled: false }));

describe("UpstreamWriter reactions on a review", () => {
  it("reacts on the review itself, through GraphQL (REST has no reactions on reviews)", async () => {
    const mutations = reviewApi();
    expect(await writer().react(UPSTREAM, REVIEW, "eyes")).toBe(99);
    expect(mutations).toEqual([{ query: expect.stringContaining("addReaction"), variables: { id: "PRR_44", content: "EYES" } }]);
  });

  it("removes a review's reaction by its content", async () => {
    const mutations = reviewApi();
    await writer().unreact(UPSTREAM, REVIEW, 99, "+1");
    expect(mutations).toEqual([{ query: expect.stringContaining("removeReaction"), variables: { id: "PRR_44", content: "THUMBS_UP" } }]);
  });

  it("leaves a review's reaction recorded without a content: it can't be named", async () => {
    const mutations = reviewApi();
    await writer().unreact(UPSTREAM, REVIEW, 99, undefined);
    expect(mutations).toEqual([]);
  });
});
