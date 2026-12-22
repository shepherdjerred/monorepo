import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import { describe, expect, it } from "vitest";

import { makeTestAgent, makeTestPrLink } from "#test-fixtures/agent-fixtures";

import { resolveMergeBatchOwners } from "./pr-owners.ts";

const NOW = "2026-12-22T18:00:00.000Z";

function makeBatch(
  overrides: Partial<MergeStatus> & Pick<MergeStatus, "id" | "members">,
): MergeStatus {
  return {
    attempt: 1,
    revision: 1,
    mode: "single",
    prepared: null,
    githubRequestId: null,
    state: "queued",
    needsAction: false,
    terminal: false,
    reason: null,
    commits: [],
    queuePosition: 1,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe("resolveMergeBatchOwners", () => {
  it("classifies active, blocked, unowned, and omits terminal batches", () => {
    const activeAgent = makeTestAgent({
      id: "11111111-1111-4111-8111-111111111111",
      key: "claude-code:active-01",
      name: "Active Owner",
      herdrCoreId: "macbook",
      herdrSpaceName: "monorepo",
      status: "active",
    });
    const blockedAgent = makeTestAgent({
      id: "22222222-2222-4222-8222-222222222222",
      key: "codex:blocked-02",
      name: "Blocked Owner",
      herdrCoreId: "karpathy",
      herdrSpaceName: "payments",
      status: "blocked",
    });
    const endedAgent = makeTestAgent({
      id: "33333333-3333-4333-8333-333333333333",
      key: "claude-code:ended-03",
      name: "Ended Owner",
      status: "ended",
    });

    const batches: MergeStatus[] = [
      makeBatch({
        id: "MB-101",
        members: [{ pr: 6101, headSha: "a".repeat(40) }],
        state: "checking",
      }),
      makeBatch({
        id: "MB-102",
        members: [{ pr: 6102, headSha: "b".repeat(40) }],
        state: "queued",
      }),
      makeBatch({
        id: "MB-103",
        members: [{ pr: 6103, headSha: "c".repeat(40) }],
        state: "needs-action",
        needsAction: true,
        affectedPr: 6103,
      }),
      makeBatch({
        id: "MB-104",
        members: [{ pr: 6104, headSha: "d".repeat(40) }],
        state: "merged",
        terminal: true,
      }),
    ];

    const result = resolveMergeBatchOwners({
      batches,
      pulls: new Map(),
      agents: [activeAgent, blockedAgent, endedAgent],
      links: [
        makeTestPrLink({
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1",
          pr: 6101,
          agent: activeAgent,
        }),
        makeTestPrLink({
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2",
          pr: 6102,
          agent: blockedAgent,
        }),
        makeTestPrLink({
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3",
          pr: 6103,
          agent: endedAgent,
        }),
      ],
    });

    expect(result.get("MB-101")).toMatchObject({
      kind: "active",
      label: "macbook / monorepo",
      agentKey: "claude-code:active-01",
    });
    expect(result.get("MB-102")).toMatchObject({
      kind: "blocked",
      label: "payments (blocked)",
      agentKey: "codex:blocked-02",
    });
    expect(result.get("MB-103")).toMatchObject({
      kind: "unowned",
      label: "Unowned (autopilot)",
    });
    expect(result.has("MB-104")).toBe(false);
  });

  it("unifies split launchId rows and supports worktree branch inference", () => {
    const cliRow = makeTestAgent({
      id: "44444444-4444-4444-8444-444444444444",
      key: "antigravity:uuid-split",
      name: "Split CLI",
      launchId: "launch-shared-1",
      herdrCoreId: null,
      herdrSpaceName: null,
      hcTerminal: null,
      hcAddress: null,
      status: "ended",
    });
    const terminalRow = makeTestAgent({
      id: "55555555-5555-4555-8555-555555555555",
      key: "herdr:karpathy:t9",
      name: "Herdr Terminal",
      launchId: "launch-shared-1",
      herdrCoreId: "karpathy",
      herdrSpaceName: "hub-ui",
      hcTerminal: "t9",
      hcAddress: "hc://karpathy/t9",
      status: "active",
      metadata: { branch: "feat/inferred-branch" },
    });

    const batches: MergeStatus[] = [
      makeBatch({
        id: "MB-201",
        members: [{ pr: 6201, headSha: "e".repeat(40) }],
      }),
      makeBatch({
        id: "MB-202",
        members: [{ pr: 6202, headSha: "f".repeat(40) }],
      }),
    ];

    const pulls = new Map([
      [
        6202,
        {
          title: "Inferred branch PR",
          branch: "feat/inferred-branch",
          authorLogin: "shepherdjerred",
        },
      ],
    ]);

    const result = resolveMergeBatchOwners({
      batches,
      pulls,
      agents: [cliRow, terminalRow],
      links: [
        makeTestPrLink({
          id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa4",
          pr: 6201,
          agent: cliRow,
        }),
      ],
    });

    expect(result.get("MB-201")).toMatchObject({
      kind: "active",
      label: "karpathy / hub-ui",
    });
    expect(result.get("MB-202")).toMatchObject({
      kind: "active",
      label: "karpathy / hub-ui",
    });
  });
});
