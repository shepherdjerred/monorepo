import { describe, expect, it } from "vitest";
import {
  AgentOrphansInputSchema,
  AgentOwnershipOutputSchema,
  type AgentKey,
  type AgentLink,
  type AgentRecord,
  type AgentStatus,
  type AgentWorktree,
} from "#shared/contract.ts";
import {
  buildAgentOwnership,
  graphFromAgents,
  resolveRootKey,
  selectPrOrphans,
  selectWorktreeOrphans,
  subtreeKeys,
  type GraphAgent,
  type PullRequestLinkRow,
  type WorktreeOwnershipRow,
} from "#domain/ownership.ts";

const NOW = "2026-12-15T12:00:00.000Z";

function graphAgent(
  key: AgentKey,
  status: AgentStatus,
  parentKey: string | null = null,
): GraphAgent {
  return { key, parentKey, status };
}

function agentRecord(
  key: AgentKey,
  status: AgentStatus,
  parentKey: string | null = null,
  lastHeartbeatAt = NOW,
): AgentRecord {
  return {
    id: crypto.randomUUID(),
    key,
    kind: "agent",
    name: key,
    initiator: "human",
    parentKey,
    launchId: null,
    hostname: "host",
    machineId: "machine",
    platform: "darwin",
    harness: "claude-code",
    herdrPane: null,
    herdrTabName: null,
    herdrTab: null,
    herdrSpaceName: null,
    herdrSpace: null,
    hcAddress: null,
    hcTerminal: null,
    herdrCoreId: null,
    costProvenance: null,
    brimSessionId: null,
    sessionLink: null,
    sessionFile: null,
    sessionId: null,
    effort: null,
    model: null,
    executable: null,
    harnessVersion: null,
    status,
    terminalState: null,
    startedAt: NOW,
    lastHeartbeatAt,
    lastActivityAt: NOW,
    endedAt: null,
    exitReason: null,
    seenCount: 1,
    firstMetadata: {},
    metadata: {},
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function worktree(
  agentKey: AgentKey,
  path: string,
  options: {
    readonly status?: "active" | "removed";
    readonly machineId?: string | null;
    readonly hostname?: string;
    readonly lastSeenAt?: string;
  } = {},
): AgentWorktree & { agentKey: AgentKey } {
  const seen = options.lastSeenAt ?? NOW;
  return {
    id: crypto.randomUUID(),
    agentId: crypto.randomUUID(),
    agentKey,
    hostname: options.hostname ?? "host",
    machineId: options.machineId === undefined ? "machine" : options.machineId,
    path,
    repo: null,
    branch: null,
    headSha: null,
    dirty: false,
    createdByAgent: true,
    isHerdrPool: false,
    status: options.status ?? "active",
    firstSeenAt: seen,
    lastSeenAt: seen,
    removedAt: options.status === "removed" ? seen : null,
  };
}

function rowFrom(
  tree: AgentWorktree & { agentKey: AgentKey },
): WorktreeOwnershipRow {
  return {
    path: tree.path,
    hostname: tree.hostname,
    machineId: tree.machineId,
    agentKey: tree.agentKey,
    lastSeenAt: tree.lastSeenAt,
    status: tree.status,
  };
}

function link(
  agentKey: AgentKey,
  kind: AgentLink["kind"],
  refId: string,
  updatedAt: string,
): AgentLink & { agentKey: AgentKey } {
  return {
    id: crypto.randomUUID(),
    agentId: crypto.randomUUID(),
    agentKey,
    kind,
    role: "related",
    refId,
    title: refId,
    url: null,
    status: null,
    viaLinkId: null,
    metadata: {},
    createdAt: updatedAt,
    updatedAt,
  };
}

function prLink(
  agentKey: AgentKey,
  refId: string,
  updatedAt: string,
  details: { readonly title: string | null; readonly status?: string | null },
): PullRequestLinkRow {
  return {
    kind: "pr",
    refId,
    title: details.title,
    url: "https://github.com/shepherdjerred/monorepo/pull/2",
    status: details.status ?? null,
    agentKey,
    updatedAt,
  };
}

describe("resolveRootKey", () => {
  const agents = [
    graphAgent("claude-code:root", "blocked"),
    graphAgent("codex:child", "ended", "claude-code:root"),
    graphAgent("cursor:grand", "idle", "codex:child"),
  ];

  it("walks parentKey to the top agent and stops on a missing parent or a cycle", () => {
    const graph = graphFromAgents(agents);
    expect(resolveRootKey("cursor:grand", graph)).toBe("claude-code:root");
    expect(resolveRootKey("claude-code:root", graph)).toBe("claude-code:root");
    expect(subtreeKeys("claude-code:root", graph)).toEqual(
      new Set(["claude-code:root", "codex:child", "cursor:grand"]),
    );
    expect(subtreeKeys("codex:child", graph).has("claude-code:root")).toBe(
      false,
    );

    const dangling = graphFromAgents([
      graphAgent("claude-code:child", "idle", "claude-code:missing"),
    ]);
    expect(resolveRootKey("claude-code:child", dangling)).toBe(
      "claude-code:child",
    );

    const cycle = graphFromAgents([
      graphAgent("claude-code:a", "ended", "claude-code:b"),
      graphAgent("claude-code:b", "active", "claude-code:a"),
    ]);
    expect(resolveRootKey("claude-code:a", cycle)).toBe("claude-code:a");
    expect(resolveRootKey("claude-code:b", cycle)).toBe("claude-code:b");
  });
});

describe("buildAgentOwnership", () => {
  const root = agentRecord("claude-code:root", "idle");
  const child = agentRecord(
    "codex:child",
    "ended",
    root.key,
    "2026-12-15T11:00:00.000Z",
  );
  const grand = agentRecord(
    "cursor:grand",
    "active",
    child.key,
    "2026-12-15T13:00:00.000Z",
  );
  const agents = [root, child, grand];
  const worktrees = [
    worktree(root.key, "/root"),
    worktree(child.key, "/child"),
    worktree(grand.key, "/grand"),
  ];
  const links = [
    link(root.key, "artifact", "art-1", "2026-12-15T10:00:00.000Z"),
    link(root.key, "commit", "abc", "2026-12-15T10:00:00.000Z"),
    link(
      child.key,
      "pr",
      "shepherdjerred/monorepo#1",
      "2026-12-15T11:00:00.000Z",
    ),
    link(child.key, "tracker_issue", "AI-1", "2026-12-15T11:00:00.000Z"),
    link(grand.key, "plan", "plan-1", "2026-12-15T12:00:00.000Z"),
    link(grand.key, "session_archive", "sess-1", "2026-12-15T12:30:00.000Z"),
  ];

  it("returns the root, direct children, and descendant worktrees and selected links", () => {
    const ownership = buildAgentOwnership({
      key: root.key,
      agents,
      worktrees,
      links,
    });
    expect(ownership).not.toBeNull();
    if (ownership === null) return;
    expect(AgentOwnershipOutputSchema.parse(ownership)).toMatchObject({
      agent: { key: root.key },
      root: { key: root.key },
      rootLive: true,
      children: [{ key: child.key }],
    });
    expect(ownership.worktrees.map((item) => item.path)).toEqual([
      "/child",
      "/grand",
      "/root",
    ]);
    expect(ownership.links.map((item) => item.kind)).toEqual([
      "session_archive",
      "plan",
      "pr",
      "artifact",
    ]);
    expect(ownership.links.every((item) => item.agentKey.length > 0)).toBe(
      true,
    );

    const childOwnership = buildAgentOwnership({
      key: child.key,
      agents,
      worktrees,
      links,
    });
    expect(childOwnership?.root.key).toBe(root.key);
    expect(childOwnership?.rootLive).toBe(true);
    expect(childOwnership?.children.map((item) => item.key)).toEqual([
      grand.key,
    ]);
    expect(childOwnership?.worktrees.map((item) => item.path)).toEqual([
      "/child",
      "/grand",
    ]);
    expect(childOwnership?.links.map((item) => item.refId)).toEqual([
      "sess-1",
      "plan-1",
      "shepherdjerred/monorepo#1",
    ]);
  });

  it("treats idle and blocked roots as live and ended or stale roots as not live", () => {
    for (const status of ["idle", "blocked"] as const) {
      const live = buildAgentOwnership({
        key: "claude-code:root",
        agents: [agentRecord("claude-code:root", status)],
        worktrees: [],
        links: [],
      });
      expect(live?.rootLive).toBe(true);
    }
    for (const status of ["ended", "stale"] as const) {
      const dead = buildAgentOwnership({
        key: "claude-code:root",
        agents: [agentRecord("claude-code:root", status)],
        worktrees: [],
        links: [],
      });
      expect(dead?.rootLive).toBe(false);
    }
    expect(
      buildAgentOwnership({
        key: "claude-code:missing",
        agents: [],
        worktrees: [],
        links: [],
      }),
    ).toBeNull();
  });
});

describe("selectWorktreeOrphans", () => {
  const root = graphAgent("claude-code:root", "active");
  const stoppedChild = graphAgent("codex:child", "ended", root.key);
  const deadRoot = graphAgent("claude-code:dead", "stale");
  const liveChild = graphAgent("codex:live-child", "active", deadRoot.key);
  const agents = [root, stoppedChild, deadRoot, liveChild];

  it("keeps a path while any live root still has it, including a stopped child", () => {
    const rows = [
      rowFrom(worktree(stoppedChild.key, "/shared", { hostname: "host-a" })),
      rowFrom(
        worktree(liveChild.key, "/shared", {
          hostname: "host-b",
          lastSeenAt: "2026-12-15T16:00:00.000Z",
        }),
      ),
      rowFrom(
        worktree(liveChild.key, "/only-dead", {
          lastSeenAt: "2026-12-15T15:00:00.000Z",
        }),
      ),
      rowFrom(
        worktree(deadRoot.key, "/only-dead", {
          machineId: "other-machine",
          lastSeenAt: "2026-12-15T14:00:00.000Z",
        }),
      ),
      rowFrom(
        worktree(deadRoot.key, "/gone", {
          status: "removed",
          lastSeenAt: "2026-12-15T17:00:00.000Z",
        }),
      ),
      rowFrom(worktree(root.key, "/root")),
    ];
    expect(selectWorktreeOrphans(agents, rows, 50)).toEqual([
      {
        path: "/only-dead",
        hostname: "host",
        machineId: "machine",
        agentKey: liveChild.key,
        rootKey: deadRoot.key,
        rootStatus: "stale",
      },
      {
        path: "/only-dead",
        hostname: "host",
        machineId: "other-machine",
        agentKey: deadRoot.key,
        rootKey: deadRoot.key,
        rootStatus: "stale",
      },
    ]);
    expect(selectWorktreeOrphans(agents, rows, 1)).toHaveLength(1);
  });
});

describe("selectPrOrphans", () => {
  const root = graphAgent("claude-code:root", "blocked");
  const child = graphAgent("codex:child", "ended", root.key);
  const dead = graphAgent("claude-code:dead", "ended");
  const deadChild = graphAgent("cursor:dead-child", "stale", dead.key);

  it("groups PR links by refId and drops a group when any linked root is live", () => {
    const links: PullRequestLinkRow[] = [
      prLink(
        child.key,
        "shepherdjerred/monorepo#1",
        "2026-12-15T10:00:00.000Z",
        {
          title: "Live tree",
        },
      ),
      prLink(
        deadChild.key,
        "shepherdjerred/monorepo#1",
        "2026-12-15T11:00:00.000Z",
        { title: "Also linked" },
      ),
      prLink(
        dead.key,
        "shepherdjerred/monorepo#2",
        "2026-12-15T09:00:00.000Z",
        {
          title: "Older",
          status: "closed",
        },
      ),
      prLink(
        deadChild.key,
        "shepherdjerred/monorepo#2",
        "2026-12-15T12:00:00.000Z",
        { title: null, status: "open" },
      ),
      {
        kind: "commit",
        refId: "abc",
        title: "ignored",
        url: null,
        status: null,
        agentKey: dead.key,
        updatedAt: NOW,
      },
    ];
    expect(selectPrOrphans([root, child, dead, deadChild], links, 50)).toEqual([
      {
        refId: "shepherdjerred/monorepo#2",
        title: "Older",
        url: "https://github.com/shepherdjerred/monorepo/pull/2",
        status: "open",
        agentKeys: [dead.key, deadChild.key].toSorted((left, right) =>
          left.localeCompare(right),
        ),
        rootKeys: [dead.key],
      },
    ]);
  });
});

describe("AgentOrphansInputSchema", () => {
  it("defaults limit to 50 and rejects values outside 1..200", () => {
    expect(AgentOrphansInputSchema.parse({ kind: "worktree" })).toEqual({
      kind: "worktree",
      limit: 50,
    });
    expect(
      AgentOrphansInputSchema.parse({ kind: "pr", limit: 200 }).limit,
    ).toBe(200);
    expect(
      AgentOrphansInputSchema.safeParse({ kind: "pr", limit: 201 }).success,
    ).toBe(false);
    expect(
      AgentOrphansInputSchema.safeParse({ kind: "worktree", limit: 0 }).success,
    ).toBe(false);
  });
});
