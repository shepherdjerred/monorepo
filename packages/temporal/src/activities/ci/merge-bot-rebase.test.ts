import {
  MergeStatusSchema,
  type MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import { expect, test, vi } from "vitest";
import {
  mergeAppUpdateCommit,
  mergeAppUpdateResponse,
} from "./merge-bot-rebase-fixtures.ts";
import {
  reconcilePendingBotRebases,
  tryAutoRebaseEvictedBotBatch,
} from "./merge-bot-rebase.ts";

const queuedSha = "b".repeat(40);
const changedSha = "e".repeat(40);
const requestedAt = "2026-01-01T00:00:00.000Z";
const appCommit = mergeAppUpdateCommit(queuedSha);
const foreignCommit = {
  ...appCommit,
  author: { login: "someone-else" },
  parents: [{ sha: queuedSha }],
};
const env = {
  OPS_HUB_URL: "https://hub.invalid",
  MERGE_WORKER_TOKEN: "fixture-worker",
  MERGE_WOODPECKER_TOKEN: "fixture-ci",
  MERGE_GITHUB_APP_ID: "123",
  MERGE_GITHUB_APP_INSTALLATION_ID: "456",
  MERGE_GITHUB_APP_PRIVATE_KEY: "fixture-key",
};

function batchStatus(overrides: Partial<MergeStatus> = {}): MergeStatus {
  return MergeStatusSchema.parse({
    id: "MB-1",
    attempt: 1,
    revision: 3,
    mode: "single",
    members: [{ pr: 12, headSha: queuedSha }],
    prepared: null,
    githubRequestId: null,
    state: "needs-action",
    needsAction: true,
    terminal: false,
    reason: `PR #12 at ${queuedSha} needs parent ${"a".repeat(40)}.`,
    commits: [],
    queuePosition: null,
    createdAt: requestedAt,
    updatedAt: requestedAt,
    ...overrides,
  });
}

type Scenario = {
  /** Head SHA of each successive pull read; the last one repeats. */
  heads: string[];
  mergeableState?: string;
  /** Commit served for the changed head; null answers 502. */
  commit?: object | null;
  compare?: Response;
  /** Emulates a Hub release that predates the `unexpected-head` action. */
  oldHub?: boolean;
  /** Reconcile a checkpoint of this age instead of starting fresh. */
  pendingMinutes?: number;
  expectedUpdateFromSha?: string;
};

async function run(scenario: Scenario) {
  const { heads, commit = appCommit, compare, oldHub = false } = scenario;
  const hubActions: string[] = [];
  const githubWrites: string[] = [];
  let pullReads = 0;
  const serveHub = (path: string, body: string) => {
    if (path.endsWith("/bot-retry")) {
      const { headSha } = JSON.parse(body);
      hubActions.push(`retry:${String(headSha)}`);
      return Response.json(
        batchStatus({ attempt: 2, state: "queued", needsAction: false }),
      );
    }
    const { action } = JSON.parse(body);
    hubActions.push(String(action));
    return oldHub && action === "unexpected-head"
      ? new Response(null, { status: 400 })
      : Response.json(batchStatus());
  };
  const request = vi.fn(async (url: string, init: RequestInit) => {
    if (url.startsWith(env.OPS_HUB_URL)) {
      return serveHub(url, typeof init.body === "string" ? init.body : "{}");
    }
    if (init.method === "PUT") {
      githubWrites.push(url);
      return Response.json({}, { status: 202 });
    }
    if (url.endsWith("/pulls/12")) {
      const sha = heads[Math.min(pullReads, heads.length - 1)];
      pullReads += 1;
      return Response.json({
        number: 12,
        state: "open",
        mergeable: true,
        mergeable_state: scenario.mergeableState ?? "clean",
        head: { sha },
        base: { ref: "main" },
        user: { login: "renovate[bot]", type: "Bot" },
      });
    }
    if (url.endsWith(`/commits/${changedSha}`)) {
      return commit === null
        ? new Response(null, { status: 502 })
        : Response.json(commit);
    }
    const accepted =
      compare ?? mergeAppUpdateResponse(url, changedSha, queuedSha);
    if (accepted !== null) return accepted;
    throw new Error(`Unexpected request: ${url}`);
  });
  const { pendingMinutes } = scenario;
  const deps = {
    env,
    signal: new AbortController().signal,
    request,
    mint: vi.fn(async () => ({ token: "ghs_rebase", expiresAt: new Date() })),
    sleep: async () => {
      /* Deterministic test clock. */
    },
    now: () => Date.parse(requestedAt) + (pendingMinutes ?? 0) * 60_000,
  };
  if (pendingMinutes === undefined) {
    const outcome = await tryAutoRebaseEvictedBotBatch(batchStatus(), deps);
    return { outcome, hubActions, githubWrites, mint: deps.mint };
  }
  const [outcome] = await reconcilePendingBotRebases(
    [
      batchStatus({
        botRebasePending: {
          pr: 12,
          previousHeadSha: queuedSha,
          expectedUpdateFromSha: scenario.expectedUpdateFromSha ?? queuedSha,
          requestedAt,
        },
      }),
    ],
    deps,
  );
  return { outcome, hubActions, githubWrites, mint: deps.mint };
}

const paths = [
  { path: "changed before the rebase", heads: [changedSha], before: [] },
  {
    path: "changed before the rebase and behind main",
    heads: [changedSha],
    mergeableState: "behind",
    before: [],
  },
  {
    path: "read back after update-branch",
    heads: [queuedSha, changedSha],
    before: ["start"],
  },
  {
    path: "found by checkpoint reconciliation",
    heads: [changedSha],
    pendingMinutes: 1,
    before: [],
  },
  {
    path: "already recorded as the checkpoint's update source",
    heads: [changedSha],
    pendingMinutes: 1,
    expectedUpdateFromSha: changedSha,
    before: [],
  },
];

test.each(paths)(
  "requeues the merge App's own update when $path",
  async ({ before, ...scenario }) => {
    const { outcome, hubActions } = await run(scenario);
    expect(outcome).toMatchObject({ retried: true, headSha: changedSha });
    expect(hubActions).toEqual([...before, `retry:${changedSha}`]);
  },
);

test.each(paths)(
  "settles a foreign push for a person when $path",
  async ({ before, ...scenario }) => {
    const { outcome, hubActions, githubWrites } = await run({
      ...scenario,
      commit: foreignCommit,
    });
    expect(outcome).toEqual({ retried: false, reason: "unexpected-head" });
    expect(hubActions).toEqual([...before, "unexpected-head"]);
    // Only the read-back path updated the branch, and it did so before the push.
    expect(githubWrites).toHaveLength(before.length);
  },
);

test.each(paths)(
  "neither requeues nor updates an unreadable head when $path",
  async ({ before, ...scenario }) => {
    const { outcome, hubActions, githubWrites } = await run({
      ...scenario,
      commit: null,
    });
    expect(outcome).toEqual({ retried: false, reason: "unreadable-head" });
    expect(hubActions).toEqual(
      scenario.pendingMinutes === undefined ? ["start"] : [],
    );
    expect(githubWrites).toHaveLength(before.length);
  },
);

test.each([
  { flaw: "another author", commit: { ...appCommit, author: { login: "x" } } },
  { flaw: "no linked author", commit: { ...appCommit, author: null } },
  {
    flaw: "no verified signature",
    commit: { ...appCommit, commit: { verification: { verified: false } } },
  },
  {
    flaw: "a different first parent",
    commit: { ...appCommit, parents: appCommit.parents.toReversed() },
  },
  {
    flaw: "one parent",
    commit: { ...appCommit, parents: appCommit.parents.slice(0, 1) },
  },
  {
    flaw: "three parents",
    commit: {
      ...appCommit,
      parents: [...appCommit.parents, { sha: "6".repeat(40) }],
    },
  },
])("refuses a head with $flaw", async ({ commit }) => {
  const { hubActions } = await run({ heads: [changedSha], commit });
  expect(hubActions).toEqual(["unexpected-head"]);
});

test("refuses a second parent that main does not contain", async () => {
  const { hubActions } = await run({
    heads: [changedSha],
    compare: Response.json({ status: "diverged" }),
  });
  expect(hubActions).toEqual(["unexpected-head"]);
});

test("a failed comparison with main is unreadable, not a refusal", async () => {
  const { outcome } = await run({
    heads: [changedSha],
    pendingMinutes: 1,
    compare: new Response(null, { status: 502 }),
  });
  expect(outcome).toEqual({ retried: false, reason: "unreadable-head" });
});

test.each([
  { cause: "stays unreadable", commit: null, before: [] },
  {
    cause: "cannot be settled by an older Hub",
    commit: foreignCommit,
    oldHub: true,
    before: ["unexpected-head"],
  },
])(
  "expires the checkpoint when the head $cause",
  async ({ before, ...scenario }) => {
    const { outcome, hubActions } = await run({
      heads: [changedSha],
      pendingMinutes: 6,
      ...scenario,
    });
    expect(outcome).toEqual({
      retried: false,
      reason: "update-branch-expired",
    });
    expect(hubActions).toEqual([...before, "expired"]);
  },
);

test("the read-only reconcile token can read commits but not write", async () => {
  const { mint } = await run({ heads: [changedSha], pendingMinutes: 1 });
  expect(mint).toHaveBeenCalledWith(
    expect.objectContaining({
      permissions: { contents: "read", pull_requests: "read" },
    }),
  );
});
