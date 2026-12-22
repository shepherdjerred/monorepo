import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import { reconcileOwnerWakeups } from "./owner-wakeups.ts";
import { buildConflictWakeupMessage } from "./owner-wakeups-enqueue.ts";
import type { OpenPrWakeupSnapshot } from "./owner-wakeups-github.ts";
import type { FetchLike } from "./delivery-sync-http.ts";

const NOW = new Date("2026-12-22T20:00:00.000Z");
const MAIN_SHA = "e".repeat(40);

const EnqueueBodySchema = z.object({
  agentKey: z.string(),
  prNumber: z.number().int(),
  eventKind: z.string(),
  headSha: z.string(),
  baseSha: z.string(),
  message: z.string(),
  metadata: z.record(z.string(), z.unknown()).optional(),
});
type EnqueueBody = z.infer<typeof EnqueueBodySchema>;

function makeAgentRecord(key: string, status: "active" | "idle" | "blocked") {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    key,
    kind: "agent",
    name: key,
    parentKey: null,
    launchId: null,
    hostname: "karpathy",
    machineId: "karpathy",
    platform: "darwin",
    harness: "codex",
    harnessVersion: null,
    executable: null,
    model: null,
    effort: null,
    sessionId: null,
    sessionFile: null,
    sessionLink: null,
    brimSessionId: null,
    costProvenance: null,
    herdrCoreId: "karpathy",
    hcTerminal: "t1",
    hcAddress: "karpathy/t1",
    herdrSpace: null,
    herdrSpaceName: null,
    herdrTab: null,
    herdrTabName: null,
    herdrPane: null,
    status,
    terminalState: status === "blocked" ? "blocked" : "idle",
    startedAt: NOW.toISOString(),
    lastHeartbeatAt: NOW.toISOString(),
    lastActivityAt: NOW.toISOString(),
    endedAt: null,
    exitReason: null,
    seenCount: 1,
    firstMetadata: {},
    metadata: {},
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
  };
}

function makeBatch(overrides: Partial<MergeStatus> = {}): MergeStatus {
  return {
    id: "MB-400",
    attempt: 2,
    revision: 3,
    mode: "single",
    members: [{ pr: 6701, headSha: "a".repeat(40) }],
    prepared: null,
    githubRequestId: null,
    state: "needs-action",
    needsAction: true,
    terminal: false,
    reason: "CI check failed on PR #6701",
    affectedPr: 6701,
    commits: [],
    queuePosition: null,
    createdAt: "2026-12-22T18:00:00.000Z",
    updatedAt: "2026-12-22T19:00:00.000Z",
    ...overrides,
  };
}

function parseRequestUrl(input: string | URL | Request): URL {
  if (typeof input === "string") return new URL(input);
  return input instanceof URL ? input : new URL(input.url);
}

function handleResolveTarget(
  url: URL,
  owners: ReadonlyMap<
    number,
    { key: string; status: "active" | "idle" | "blocked" }
  >,
): Response {
  const parsed = z
    .object({ target: z.string() })
    .parse(JSON.parse(url.searchParams.get("input") ?? "{}"));
  const prMatch = /#(\d+)$/u.exec(parsed.target);
  const prNum = prMatch?.[1] === undefined ? 0 : Number(prMatch[1]);
  const owner = owners.get(prNum);
  const agent =
    owner === undefined ? null : makeAgentRecord(owner.key, owner.status);
  return Response.json({
    result: {
      data: {
        parsed: {
          kind: "pr",
          refId: parsed.target,
          repo: "shepherdjerred/monorepo",
          prNumber: prNum || 1,
        },
        agents: agent === null ? [] : [agent],
        primaryAgent: agent,
        matchedVia: "link:pr",
      },
    },
  });
}

function handleEnqueueWakeup(
  raw: string,
  owners: ReadonlyMap<
    number,
    { key: string; status: "active" | "idle" | "blocked" }
  >,
  enqueuedCalls: EnqueueBody[],
): Response {
  const body = EnqueueBodySchema.parse(JSON.parse(raw));
  enqueuedCalls.push(body);
  const blocked = owners.get(body.prNumber)?.status === "blocked";
  return Response.json({
    result: {
      data: {
        wakeup: {
          id: "22222222-2222-4222-8222-222222222222",
          agentId: "11111111-1111-4111-8111-111111111111",
          agentKey: body.agentKey,
          hostname: "karpathy",
          machineId: "karpathy",
          hcTerminal: "t1",
          hcAddress: "karpathy/t1",
          prNumber: body.prNumber,
          eventKind: body.eventKind,
          headSha: body.headSha,
          baseSha: body.baseSha,
          status: blocked ? "suppressed" : "pending",
          message: body.message,
          metadata: body.metadata ?? {},
          suppressedReason: blocked ? "agent_blocked" : null,
          deliveryError: null,
          attemptCount: 0,
          claimedAt: null,
          deliveredAt: null,
          expiresAt: "2026-12-23T20:00:00.000Z",
          createdAt: NOW.toISOString(),
          updatedAt: NOW.toISOString(),
        },
        created: true,
        deduplicated: false,
        suppressed: blocked,
        reason: blocked ? "agent_blocked" : null,
      },
    },
  });
}

function buildMockFetch(params: {
  readonly batches: readonly MergeStatus[];
  readonly owners: ReadonlyMap<
    number,
    { key: string; status: "active" | "idle" | "blocked" }
  >;
  readonly enqueuedCalls: EnqueueBody[];
  readonly hubFail?: boolean;
}): FetchLike {
  return async (input, init) => {
    const url = parseRequestUrl(input);
    if (url.origin === "https://hub.example.test") {
      return params.hubFail
        ? Response.json({ error: "down" }, { status: 503 })
        : Response.json({ items: params.batches });
    }
    if (url.pathname === "/trpc/agents.resolveTarget") {
      return handleResolveTarget(url, params.owners);
    }
    if (url.pathname === "/trpc/wakeups.enqueue") {
      const raw = typeof init?.body === "string" ? init.body : "{}";
      return handleEnqueueWakeup(raw, params.owners, params.enqueuedCalls);
    }
    return Response.json({ error: "unexpected" }, { status: 404 });
  };
}

describe("reconcileOwnerWakeups", () => {
  it("emits merge-needs-action and pr-ready-unqueued wakeups while filtering queued, draft, young, and renovate PRs", async () => {
    const enqueuedCalls: EnqueueBody[] = [];
    const owners = new Map<
      number,
      { key: string; status: "active" | "idle" | "blocked" }
    >([
      [6701, { key: "codex:owner-6701", status: "idle" }],
      [6702, { key: "codex:owner-6702", status: "active" }],
      [6703, { key: "claude-code:blocked-6703", status: "blocked" }],
    ]);
    const batches: MergeStatus[] = [
      makeBatch({ id: "MB-400", attempt: 2, affectedPr: 6701 }),
      makeBatch({
        id: "MB-401",
        state: "queued",
        needsAction: false,
        members: [{ pr: 6710, headSha: "b".repeat(40) }],
        affectedPr: undefined,
      }),
    ];
    const snapshot: OpenPrWakeupSnapshot = {
      mainSha: MAIN_SHA,
      pullRequests: [
        // Ready, untouched 45m, unqueued -> should enqueue!
        {
          number: 6702,
          title: "Ready PR",
          url: "https://github.com/shepherdjerred/monorepo/pull/6702",
          isDraft: false,
          updatedAt: "2026-12-22T19:15:00.000Z",
          mergeable: "MERGEABLE",
          headRefName: "feat/ready",
          baseRefName: "main",
          authorLogin: "shepherdjerred",
          headSha: "c".repeat(40),
          codeReviewSuccess: true,
          mergeConflictSuccess: true,
        },
        // Ready, untouched 50m, owner blocked -> forwarded to agents which marks suppressed.
        {
          number: 6703,
          title: "Blocked owner PR",
          url: "https://github.com/shepherdjerred/monorepo/pull/6703",
          isDraft: false,
          updatedAt: "2026-12-22T19:10:00.000Z",
          mergeable: "MERGEABLE",
          headRefName: "feat/blocked",
          baseRefName: "main",
          authorLogin: "shepherdjerred",
          headSha: "d".repeat(40),
          codeReviewSuccess: true,
          mergeConflictSuccess: true,
        },
        // Already queued in MB-401 -> skipped!
        {
          number: 6710,
          title: "Already queued",
          url: "https://github.com/shepherdjerred/monorepo/pull/6710",
          isDraft: false,
          updatedAt: "2026-12-22T18:00:00.000Z",
          mergeable: "MERGEABLE",
          headRefName: "feat/queued",
          baseRefName: "main",
          authorLogin: "shepherdjerred",
          headSha: "b".repeat(40),
          codeReviewSuccess: true,
          mergeConflictSuccess: true,
        },
        // Untouched only 10m -> skipped!
        {
          number: 6711,
          title: "Too fresh",
          url: "https://github.com/shepherdjerred/monorepo/pull/6711",
          isDraft: false,
          updatedAt: "2026-12-22T19:50:00.000Z",
          mergeable: "MERGEABLE",
          headRefName: "feat/fresh",
          baseRefName: "main",
          authorLogin: "shepherdjerred",
          headSha: "f".repeat(40),
          codeReviewSuccess: true,
          mergeConflictSuccess: true,
        },
        // Draft -> skipped!
        {
          number: 6712,
          title: "Draft PR",
          url: "https://github.com/shepherdjerred/monorepo/pull/6712",
          isDraft: true,
          updatedAt: "2026-12-22T18:00:00.000Z",
          mergeable: "MERGEABLE",
          headRefName: "feat/draft",
          baseRefName: "main",
          authorLogin: "shepherdjerred",
          headSha: "1".repeat(40),
          codeReviewSuccess: true,
          mergeConflictSuccess: true,
        },
        // Missing code-review -> skipped!
        {
          number: 6713,
          title: "Pending review",
          url: "https://github.com/shepherdjerred/monorepo/pull/6713",
          isDraft: false,
          updatedAt: "2026-12-22T18:00:00.000Z",
          mergeable: "MERGEABLE",
          headRefName: "feat/pending",
          baseRefName: "main",
          authorLogin: "shepherdjerred",
          headSha: "2".repeat(40),
          codeReviewSuccess: false,
          mergeConflictSuccess: true,
        },
      ],
    };

    const mockFetch = buildMockFetch({ batches, owners, enqueuedCalls });
    const summary = await reconcileOwnerWakeups({
      agentsTarget: {
        baseUrl: "https://agents.example.test",
        token: "agents-tok",
        fetch: mockFetch,
        signal: undefined,
      },
      mergeHubTarget: {
        baseUrl: "https://hub.example.test",
        token: "hub-tok",
        fetch: mockFetch,
        signal: undefined,
      },
      fetchOpenPrSnapshot: async () => snapshot,
      now: NOW,
    });

    expect(summary).toEqual({
      enabled: true,
      mergeNeedsActionEnqueued: 1,
      readyUnqueuedEnqueued: 1,
      deduplicated: 0,
      suppressed: 1,
      noOwner: 0,
      warnings: [],
    });
    expect(
      enqueuedCalls.map((call) => [
        call.eventKind,
        call.prNumber,
        call.baseSha,
      ]),
    ).toEqual([
      ["merge-needs-action", 6701, "MB-400:a2"],
      ["pr-ready-unqueued", 6702, MAIN_SHA],
      ["pr-ready-unqueued", 6703, MAIN_SHA],
    ]);
  });

  it("respects ownerWakeupEnabled=false and skips ready-unqueued when Hub Merge fetch fails", async () => {
    const enqueuedCalls: EnqueueBody[] = [];
    const mockFetch = buildMockFetch({
      batches: [],
      owners: new Map(),
      enqueuedCalls,
      hubFail: true,
    });

    const disabled = await reconcileOwnerWakeups({
      agentsTarget: {
        baseUrl: "https://agents.example.test",
        token: "agents-tok",
        fetch: mockFetch,
        signal: undefined,
      },
      ownerWakeupEnabled: false,
    });
    expect(disabled.enabled).toBe(false);
    expect(enqueuedCalls).toHaveLength(0);

    let githubQueried = false;
    const hubDown = await reconcileOwnerWakeups({
      agentsTarget: {
        baseUrl: "https://agents.example.test",
        token: "agents-tok",
        fetch: mockFetch,
        signal: undefined,
      },
      mergeHubTarget: {
        baseUrl: "https://hub.example.test",
        token: "hub-tok",
        fetch: mockFetch,
        signal: undefined,
      },
      fetchOpenPrSnapshot: async () => {
        githubQueried = true;
        return null;
      },
      now: NOW,
    });
    expect(githubQueried).toBe(false);
    expect(hubDown.warnings[0]).toContain("503");
  });
});

describe("buildConflictWakeupMessage", () => {
  it("formats concise conflict wakeup messages", () => {
    const msg = buildConflictWakeupMessage({
      prNumber: 6749,
      baseSha: MAIN_SHA,
      conflictPaths: ["a.ts", "b.ts", "c.ts", "d.ts"],
    });
    expect(msg).toContain("PR #6749");
    expect(msg).toContain("eeeeeee");
    expect(msg).toContain("a.ts, b.ts, c.ts (+1 more)");
  });
});
