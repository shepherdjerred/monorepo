import { describe, expect, it } from "vitest";
import { classifyPullRequestOwnership } from "./pr-ownership.ts";
import {
  normalizePullRequestRef,
  pullRequestRefCandidates,
  type MergeQueueBatchInput,
  type OpenPullRequestInput,
  type OwnershipAgentSummary,
  type PullRequestOwnershipLink,
} from "./pr-ownership-contract.ts";

const NOW = new Date("2026-12-22T20:00:00.000Z");

function makePr(
  overrides: Partial<OpenPullRequestInput> & { number: number },
): OpenPullRequestInput {
  return {
    repo: "shepherdjerred/monorepo",
    title: `PR #${String(overrides.number)}`,
    url: `https://github.com/shepherdjerred/monorepo/pull/${String(overrides.number)}`,
    authorLogin: "shepherdjerred",
    isBot: false,
    draft: false,
    branch: `feat/pr-${String(overrides.number)}`,
    baseRefName: "main",
    mergeable: "MERGEABLE",
    checks: "PASSING",
    labels: [],
    updatedAt: "2026-12-22T19:00:00.000Z",
    ...overrides,
  };
}

function makeAgent(
  overrides: Partial<OwnershipAgentSummary> & {
    key: OwnershipAgentSummary["key"];
  },
): OwnershipAgentSummary {
  return {
    parentKey: null,
    status: "active",
    harness: "antigravity",
    machineId: "karpathy",
    hostname: "karpathy",
    launchId: null,
    herdrCoreId: "karpathy",
    hcTerminal: null,
    hcAddress: null,
    herdrSpaceName: null,
    herdrTabName: null,
    branch: null,
    lastHeartbeatAt: "2026-12-22T19:59:00.000Z",
    ...overrides,
  };
}

describe("normalizePullRequestRef", () => {
  it("normalizes canonical refs, short refs, numbers, and GitHub URLs", () => {
    expect(normalizePullRequestRef("shepherdjerred/monorepo#6749")).toEqual({
      repo: "shepherdjerred/monorepo",
      number: 6749,
      refId: "shepherdjerred/monorepo#6749",
    });
    expect(normalizePullRequestRef("PR#6749")).toEqual({
      repo: "shepherdjerred/monorepo",
      number: 6749,
      refId: "shepherdjerred/monorepo#6749",
    });
    expect(normalizePullRequestRef("#6749")).toEqual({
      repo: "shepherdjerred/monorepo",
      number: 6749,
      refId: "shepherdjerred/monorepo#6749",
    });
    expect(normalizePullRequestRef("6749")).toEqual({
      repo: "shepherdjerred/monorepo",
      number: 6749,
      refId: "shepherdjerred/monorepo#6749",
    });
    expect(
      normalizePullRequestRef(
        "https://github.com/ShepherdJerred/Monorepo/pull/6749/files",
      ),
    ).toEqual({
      repo: "shepherdjerred/monorepo",
      number: 6749,
      refId: "shepherdjerred/monorepo#6749",
    });
    expect(normalizePullRequestRef("not-a-pr")).toBeNull();
  });

  it("builds candidate stored refIds for lookup", () => {
    expect(pullRequestRefCandidates("PR#6749")).toEqual(
      expect.arrayContaining([
        "shepherdjerred/monorepo#6749",
        "PR#6749",
        "#6749",
        "6749",
      ]),
    );
  });
});

describe("classifyPullRequestOwnership", () => {
  it("classifies all five states and sorts by operational urgency", () => {
    const agents: OwnershipAgentSummary[] = [
      makeAgent({
        key: "antigravity:karpathy-t18n",
        status: "active",
        herdrSpaceName: "media",
        hcTerminal: "t18n",
        hcAddress: "karpathy/t18n",
      }),
      makeAgent({
        key: "claude-code:repo-quality",
        harness: "claude-code",
        status: "blocked",
        herdrSpaceName: "repo quality",
        hcTerminal: "t16w",
        hcAddress: "karpathy/t16w",
      }),
      makeAgent({
        key: "codex:dead-agent",
        harness: "codex",
        status: "ended",
      }),
    ];

    const links: PullRequestOwnershipLink[] = [
      {
        refId: "shepherdjerred/monorepo#6749",
        agentKey: "antigravity:karpathy-t18n",
        role: "owner",
        status: "claimed",
        updatedAt: "2026-12-22T19:50:00.000Z",
        url: null,
      },
      {
        refId: "shepherdjerred/monorepo#6583",
        agentKey: "claude-code:repo-quality",
        role: "creator",
        status: "claimed",
        updatedAt: "2026-12-19T09:18:00.000Z",
        url: null,
      },
      {
        refId: "shepherdjerred/monorepo#6631",
        agentKey: "codex:dead-agent",
        role: "creator",
        status: null,
        updatedAt: "2026-12-20T08:30:00.000Z",
        url: null,
      },
    ];

    const batches: MergeQueueBatchInput[] = [
      {
        id: "MB-84",
        state: "queued",
        trainId: "MT-20",
        queuePosition: 4,
        needsAction: false,
        producer: "data-dragon",
        reason: "Verifying",
        members: [{ pr: 6721 }],
      },
      {
        id: "MB-85",
        state: "needs-action",
        trainId: null,
        queuePosition: null,
        needsAction: true,
        producer: "data-dragon",
        reason: "CI failed",
        members: [{ pr: 6722 }],
      },
    ];

    const report = classifyPullRequestOwnership({
      openPrs: [
        makePr({ number: 6749 }),
        makePr({ number: 6583, mergeable: "CONFLICTING" }),
        makePr({ number: 6631, draft: true }),
        makePr({
          number: 6721,
          isBot: true,
          authorLogin: "app/long-summer-intern",
        }),
        makePr({
          number: 6722,
          isBot: true,
          authorLogin: "app/long-summer-intern",
        }),
        makePr({
          number: 4239,
          branch: "release-please--branches--main",
          isBot: true,
        }),
        makePr({ number: 5606, draft: true, labels: ["unowned-ok"] }),
      ],
      links,
      agents,
      mergeBatches: batches,
      now: NOW,
    });

    expect(report.counts).toEqual({
      total: 7,
      orphan: 1,
      queue_autopilot: 2,
      owner_blocked: 1,
      active: 1,
      exempt: 2,
    });

    expect(
      report.items.map((item) => [
        item.pr.number,
        item.state,
        item.actionUrgent,
      ]),
    ).toEqual([
      [6631, "orphan", true],
      [6722, "queue_autopilot", true],
      [6721, "queue_autopilot", false],
      [6583, "owner_blocked", true],
      [6749, "active", false],
      [5606, "exempt", false],
      [4239, "exempt", false],
    ]);
  });
});

describe("classifyPullRequestOwnership edge cases", () => {
  it("unifies Antigravity split UUID + terminal rows via shared launchId", () => {
    const launchId = "87c64ae6-eb0e-4a39-ba34-8eeefb89de6e";
    const agents: OwnershipAgentSummary[] = [
      makeAgent({
        key: "antigravity:426788c8-3916-4530-9179-f0a7224b1cae",
        status: "stale",
        launchId,
        herdrSpaceName: null,
        hcTerminal: "t17v",
        hcAddress: "t17v",
        lastHeartbeatAt: "2026-12-22T18:00:00.000Z",
      }),
      makeAgent({
        key: "antigravity:macbook-t17v",
        status: "active",
        launchId,
        machineId: "macbook",
        herdrCoreId: "macbook",
        herdrSpaceName: "orphans",
        hcTerminal: "t17v",
        hcAddress: "t17v",
        lastHeartbeatAt: "2026-12-22T19:59:30.000Z",
      }),
    ];

    const report = classifyPullRequestOwnership({
      openPrs: [makePr({ number: 6755 })],
      links: [
        {
          refId: "shepherdjerred/monorepo#6755",
          agentKey: "antigravity:426788c8-3916-4530-9179-f0a7224b1cae",
          role: "creator",
          status: null,
          updatedAt: "2026-12-22T19:30:00.000Z",
          url: null,
        },
      ],
      agents,
      now: NOW,
    });

    expect(report.items[0]?.state).toBe("active");
    expect(report.items[0]?.confidence).toBe("claimed");
    expect(report.items[0]?.owner?.herdrSpaceName).toBe("orphans");
    expect(report.items[0]?.root?.status).toBe("active");
  });

  it("respects released claims and handoff precedence", () => {
    const agents: OwnershipAgentSummary[] = [
      makeAgent({
        key: "antigravity:old-owner",
        status: "active",
        herdrSpaceName: "old",
      }),
      makeAgent({
        key: "antigravity:new-owner",
        status: "active",
        herdrSpaceName: "new",
      }),
    ];

    const releasedReport = classifyPullRequestOwnership({
      openPrs: [makePr({ number: 6720 })],
      links: [
        {
          refId: "shepherdjerred/monorepo#6720",
          agentKey: "antigravity:old-owner",
          role: "owner",
          status: "claimed",
          updatedAt: "2026-12-22T19:00:00.000Z",
          url: null,
        },
        {
          refId: "shepherdjerred/monorepo#6720",
          agentKey: "antigravity:old-owner",
          role: "owner",
          status: "released",
          updatedAt: "2026-12-22T19:10:00.000Z",
          url: null,
        },
      ],
      agents,
      now: NOW,
    });
    expect(releasedReport.items[0]?.state).toBe("orphan");

    const handoffReport = classifyPullRequestOwnership({
      openPrs: [makePr({ number: 6720 })],
      links: [
        {
          refId: "shepherdjerred/monorepo#6720",
          agentKey: "antigravity:old-owner",
          role: "creator",
          status: "claimed",
          updatedAt: "2026-12-22T19:00:00.000Z",
          url: null,
        },
        {
          refId: "shepherdjerred/monorepo#6720",
          agentKey: "antigravity:new-owner",
          role: "owner",
          status: "claimed",
          updatedAt: "2026-12-22T19:20:00.000Z",
          url: null,
        },
      ],
      agents,
      now: NOW,
    });
    expect(handoffReport.items[0]?.state).toBe("active");
    expect(handoffReport.items[0]?.owner?.key).toBe("antigravity:new-owner");
  });

  it("falls back to inferred live worktree branch checkout and ignores trunk", () => {
    const agents: OwnershipAgentSummary[] = [
      makeAgent({
        key: "antigravity:karpathy-t18r",
        status: "active",
        herdrSpaceName: "tsmc event",
        branch: "audit-event-readiness-snow-spawn",
      }),
    ];

    const report = classifyPullRequestOwnership({
      openPrs: [
        makePr({ number: 6707, branch: "audit-event-readiness-snow-spawn" }),
        makePr({ number: 6708, branch: "unclaimed-branch" }),
      ],
      links: [],
      agents,
      now: NOW,
    });

    const p6707 = report.items.find((i) => i.pr.number === 6707);
    const p6708 = report.items.find((i) => i.pr.number === 6708);
    expect(p6707?.state).toBe("active");
    expect(p6707?.confidence).toBe("inferred");
    expect(p6708?.state).toBe("orphan");
  });

  it("marks idle owner as owner_blocked when stale and PR needs attention", () => {
    const agents: OwnershipAgentSummary[] = [
      makeAgent({
        key: "codex:idle-long",
        status: "idle",
        lastHeartbeatAt: "2026-12-22T10:00:00.000Z",
      }),
    ];
    const report = classifyPullRequestOwnership({
      openPrs: [makePr({ number: 6800, mergeable: "CONFLICTING" })],
      links: [
        {
          refId: "shepherdjerred/monorepo#6800",
          agentKey: "codex:idle-long",
          role: "owner",
          status: "claimed",
          updatedAt: "2026-12-22T10:00:00.000Z",
          url: null,
        },
      ],
      agents,
      now: NOW,
      idleStaleHours: 6,
    });
    expect(report.items[0]?.state).toBe("owner_blocked");
    expect(report.items[0]?.actionUrgent).toBe(true);
  });

  it("does not unify two live agents sharing a terminal when their launchIds differ", () => {
    const agents: OwnershipAgentSummary[] = [
      makeAgent({
        key: "antigravity:old-launch",
        status: "idle",
        launchId: "launch-old",
        herdrCoreId: "macbook",
        hcTerminal: "t6",
        lastHeartbeatAt: "2026-12-22T10:00:00.000Z",
      }),
      makeAgent({
        key: "antigravity:new-launch",
        status: "active",
        launchId: "launch-new",
        herdrCoreId: "macbook",
        hcTerminal: "t6",
        lastHeartbeatAt: NOW.toISOString(),
      }),
    ];
    const report = classifyPullRequestOwnership({
      openPrs: [makePr({ number: 6801, checks: "FAILING" })],
      links: [
        {
          refId: "shepherdjerred/monorepo#6801",
          agentKey: "antigravity:old-launch",
          role: "owner",
          status: "claimed",
          updatedAt: "2026-12-22T10:00:00.000Z",
          url: null,
        },
      ],
      agents,
      now: NOW,
      idleStaleHours: 6,
    });
    expect(report.items[0]?.state).toBe("owner_blocked");
    expect(report.items[0]?.owner?.key).toBe("antigravity:old-launch");
  });
});
