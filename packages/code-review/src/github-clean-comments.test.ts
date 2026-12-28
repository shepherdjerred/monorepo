import { afterEach, expect, test, vi } from "vitest";
import { fetchCleanCompletionComment } from "./github-clean-comments.ts";
import { resolveReviewState } from "./github.ts";
import { evaluateGate } from "./gate.ts";
import {
  coderabbitProvider,
  parseCoderabbitCleanHead,
} from "./providers/coderabbit.ts";
import { codexProvider, parseCodexReceiptHead } from "./providers/codex.ts";

const head = "6cbcd33966e8a5b5522a22f41b86304109be9901";
const older = "5e7bda1a448ff462650fa16965f249cf15237c0d";
const pushed = "2026-10-01T06:43:00Z";
const completed = "2026-10-01T06:48:00Z";
// Trimmed completion artifacts observed on PR #3364. Commit links outside the
// final coverage marker are deliberately irrelevant to this contract.
const body = `<!-- recent_review_start -->
No actionable comments were generated in the recent review. 🎉
<!-- recent_review_end -->
<!-- final_review_risk_coverage:{"sourceCommitId":"${head}","coveredCommitId":"${head}","kind":"reviewed"} -->`;
const input = {
  repo: "o/r",
  number: 1,
  prNumber: 1,
  token: "token",
  provider: coderabbitProvider,
  head,
  headPushedAt: pushed,
};
const comment = {
  body,
  updated_at: completed,
  user: { login: "coderabbitai[bot]" },
};

afterEach(() => vi.restoreAllMocks());

function mockComments(comments: unknown, reviews: unknown = []): void {
  vi.spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (url: string | URL | Request) =>
        Response.json(
          (url instanceof Request ? url.url : url.toString()).includes(
            "/reviews?",
          )
            ? reviews
            : comments,
        ),
      { preconnect: globalThis.fetch.preconnect },
    ),
  );
}

test("resolves a completed clean comment without a formal PR review", async () => {
  mockComments([comment]);
  await expect(resolveReviewState(input)).resolves.toMatchObject({
    state: "reviewed",
    completionSignal: "issue-comment",
    reviewedCommit: head,
    reviewedAt: completed,
  });
});

// #7547 carries its result in the status and its run details separately.
const clean = "No actionable comments were generated in the recent review.";
const status = `<!-- recent_review_status_start -->

${clean}

<!-- recent_review_status_end -->`;
const info = `<!-- recent_review_start -->
<details><summary>Recent review info</summary>Run configuration</details>
<!-- recent_review_end -->`;
const current = `${status}
<!-- final_review_risk_coverage:{"sourceCommitId":"${head}","coveredCommitId":"${head}","kind":"reviewed"} -->`;

test("accepts a standalone clean status with exact reviewed coverage", () => {
  expect(parseCoderabbitCleanHead(current)).toBe(head);
});

test("accepts the separate review info panel on a fresh bot comment", async () => {
  const decorated = info.replace(
    "Recent review info",
    '<strong><picture><img alt=""></picture> Recent review info</strong>',
  );
  mockComments([{ ...comment, body: `${current}\n${decorated}` }]);
  await expect(resolveReviewState(input)).resolves.toMatchObject({
    state: "reviewed",
    completionSignal: "issue-comment",
    reviewedCommit: head,
    reviewedAt: completed,
  });
});

test.each([
  ["quoted result", current.replace(clean, `> ${clean}`)],
  ["conflicting result", current.replace(clean, `${clean}\nFindings pending`)],
  ["duplicate status", `${current}\n${status}`],
  ["duplicate info", `${current}\n${info}\n${info}`],
  ["old verdict and new status", `${status}\n${body}`],
  ["unpaired end", `${body}\n<!-- recent_review_status_end -->`],
  ["wrong end", current.replace("review_status_end", "review_end")],
  ["unclosed info", `${current}\n<!-- recent_review_start -->`],
  [
    "unrelated summary",
    `${current}\n${info.replace("Recent review info", "Another result mentioning Recent review info")}`,
  ],
  ["reversed panels", `${info}\n${current}`],
  [
    "conflicting info",
    `${current}\n${info.replace("Run configuration", "Actionable comments posted: 1")}`,
  ],
  ["partial coverage", current.replace(head, older)],
  ["major finding", `${current}\n_🟠 Major_`],
])("rejects a new status with %s", (_description, candidate) => {
  expect(parseCoderabbitCleanHead(candidate)).toBeNull();
});

test("clean comment completion does not override an unresolved critical thread", async () => {
  mockComments([comment]);
  const completion = await resolveReviewState(input);
  const decision = evaluateGate({
    head,
    provider: coderabbitProvider,
    reviewState: completion.state,
    policy: {
      maxBlockingPriority: 2,
      alwaysBlockingPriority: 1,
      lowSeverity: "always",
    },
    threads: [
      {
        authorLogin: "coderabbitai[bot]",
        isResolved: false,
        isOutdated: false,
        path: "policy.tf",
        line: 1,
        url: null,
        priority: 0,
        title: "Critical finding",
        threadId: "thread-1",
        commentId: null,
        raisedInReview: null,
      },
    ],
  });
  expect(decision.state).toBe("failed");
});

test("completion lookup scans later comment pages", async () => {
  let requests = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async () => {
        requests += 1;
        return requests === 1
          ? Response.json([], {
              headers: {
                Link: '<https://api.github.com/repos/o/r/issues/1/comments?page=2>; rel="next"',
              },
            })
          : Response.json([comment]);
      },
      { preconnect: globalThis.fetch.preconnect },
    ),
  );
  await expect(fetchCleanCompletionComment(input)).resolves.toEqual({
    atHead: { reviewedAt: completed },
    earlierHead: false,
  });
  expect(requests).toBe(2);
});

test.each([
  [
    "wrong author",
    { ...comment, user: { login: "not-coderabbitai[bot]" } },
    pushed,
  ],
  ["stale comment", { ...comment, updated_at: "2026-10-01T06:42:00Z" }, pushed],
  ["unknown push", comment, null],
  [
    "old coverage rewritten after push",
    { ...comment, body: body.replaceAll(head, older) },
    pushed,
  ],
])("rejects %s", async (_description, candidate, headPushedAt) => {
  mockComments([candidate]);
  const result = await fetchCleanCompletionComment({ ...input, headPushedAt });
  expect(result.atHead).toBeNull();
});

test.each([
  ["walkthrough only", "Walkthrough of changes"],
  [
    "coverage without clean declaration",
    body.replace(
      "No actionable comments were generated in the recent review.",
      "Actionable comments posted: 1",
    ),
  ],
  [
    "partial coverage",
    body.replace(`coveredCommitId":"${head}`, `coveredCommitId":"${older}`),
  ],
  ["in-progress metadata", body.replace('"reviewed"', '"pending"')],
  [
    "malformed metadata",
    body.replace('{"sourceCommitId"', '{broken:"sourceCommitId"'),
  ],
  ["duplicate coverage", `${body}\n${body}`],
  ["critical finding", `${body}\n_🔴 Critical_`],
  ["major finding", `${body}\n_🟠 Major_`],
  ["minor finding", `${body}\n_🟡 Minor_`],
])("does not call %s a clean review", (_description, candidate) => {
  expect(parseCoderabbitCleanHead(candidate)).toBeNull();
});

test("latest coverage cannot be masked by an older clean comment", async () => {
  mockComments([
    comment,
    {
      ...comment,
      updated_at: "2026-10-01T06:49:00Z",
      body: body.replace('"reviewed"', '"pending"'),
    },
  ]);
  const result = await fetchCleanCompletionComment(input);
  expect(result.atHead).toBeNull();
});

test("formal review at head still wins over missing comment completion", async () => {
  mockComments(
    [],
    [
      {
        user: { login: "coderabbitai[bot]" },
        commit_id: head,
        submitted_at: completed,
        state: "COMMENTED",
        id: 1,
      },
    ],
  );
  await expect(resolveReviewState(input)).resolves.toMatchObject({
    state: "reviewed",
    completionSignal: "review-at-head",
    reviewedCommit: head,
  });
});

test("unexpected GitHub comment response fails loudly", async () => {
  mockComments({ unexpected: true });
  await expect(fetchCleanCompletionComment(input)).rejects.toThrow(
    "was not an array",
  );
});

test.each([null, "bad"])(
  "invalid completion timestamp %s fails loudly",
  async (updatedAt) => {
    mockComments([{ ...comment, updated_at: updatedAt }]);
    await expect(fetchCleanCompletionComment(input)).rejects.toThrow(
      "no valid updated_at",
    );
  },
);

// Shape of the Codex receipt observed on PR #4014.
function codexReceipt(
  sha: string,
  wording = "Didn't find any major issues. Nice work!",
) {
  return `<!-- codex-review-receipt:v1 -->\n\nCodex Review: ${wording}\n\n**Reviewed commit:** \`${sha}\`\n\n<details> <summary>About Codex in GitHub</summary></details>`;
}

function codexComment(sha: string, updatedAt = completed) {
  return {
    body: codexReceipt(sha),
    updated_at: updatedAt,
    user: { login: "chatgpt-codex-connector[bot]" },
  };
}

test("a Codex receipt is read only when it reports a clean review", () => {
  expect(parseCodexReceiptHead(codexReceipt("6cbcd33966"))).toBe("6cbcd33966");
  expect(
    parseCodexReceiptHead(
      codexReceipt("6cbcd33966", "Here are some suggestions."),
    ),
  ).toBeNull();
  expect(
    parseCodexReceiptHead(
      codexReceipt("6cbcd33966").replace("codex-review-receipt:v1", ""),
    ),
  ).toBeNull();
});

test("a clean Codex receipt naming the head by abbreviation completes the review", async () => {
  mockComments([codexComment(head.slice(0, 10))]);
  await expect(
    resolveReviewState({ ...input, provider: codexProvider }),
  ).resolves.toMatchObject({
    state: "reviewed",
    completionSignal: "issue-comment",
    priorRound: false,
  });
});

test("a receipt for an earlier commit marks a prior round, not this head", async () => {
  mockComments([codexComment(older.slice(0, 10), "2026-10-01T06:00:00Z")]);
  await expect(
    resolveReviewState({ ...input, provider: codexProvider }),
  ).resolves.toMatchObject({ state: "reviewing", priorRound: true });
});
