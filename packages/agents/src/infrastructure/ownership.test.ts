import { describe, expect, it } from "vitest";
import { AgentOwnershipOutputSchema } from "#shared/contract.ts";
import { InMemoryAgentsRepository } from "#infrastructure/in-memory-repository.ts";

const NOW = new Date("2026-12-15T12:00:00.000Z");

async function register(
  repo: InMemoryAgentsRepository,
  key: string,
  status: "active" | "idle" | "blocked" | "ended" | "stale",
  parentKey?: string,
): Promise<void> {
  await repo.registerAgent(
    {
      agent: {
        key,
        kind: "agent",
        name: key,
        metadata: {
          ...(parentKey === undefined ? {} : { parentKey }),
          hostname: "host",
          machineId: "machine",
        },
      },
      status,
    },
    NOW,
  );
}

async function checkout(
  repo: InMemoryAgentsRepository,
  agentKey: string,
  path: string,
  options: {
    readonly machineId?: string;
    readonly hostname?: string;
    readonly observedAt?: string;
    readonly removed?: boolean;
  } = {},
): Promise<void> {
  await repo.reportWorktree(
    {
      agentKey,
      machineId: options.machineId ?? "machine",
      hostname: options.hostname ?? "host",
      path,
      ...(options.removed === true ? { removed: true } : {}),
      ...(options.observedAt === undefined
        ? {}
        : { observedAt: options.observedAt }),
    },
    NOW,
  );
}

describe("in-memory ownership and orphans", () => {
  it("reports descendant ownership and path-level orphans with grouped dead PRs", async () => {
    const repo = new InMemoryAgentsRepository();
    await register(repo, "claude-code:root", "blocked");
    await register(repo, "codex:child", "ended", "claude-code:root");
    await register(repo, "cursor:grand", "stale", "codex:child");
    await register(repo, "claude-code:dead", "stale");
    await register(repo, "codex:dead-child", "active", "claude-code:dead");

    await checkout(repo, "codex:child", "/shared", {
      hostname: "host-a",
      observedAt: "2026-12-15T12:00:00.000Z",
    });
    await checkout(repo, "codex:dead-child", "/shared", {
      hostname: "host-b",
      observedAt: "2026-12-15T16:00:00.000Z",
    });
    await checkout(repo, "codex:dead-child", "/only-dead", {
      observedAt: "2026-12-15T15:00:00.000Z",
    });
    await checkout(repo, "codex:dead-child", "/live-under-dead", {
      observedAt: "2026-12-15T17:00:00.000Z",
    });
    await checkout(repo, "claude-code:dead", "/only-dead", {
      machineId: "other-machine",
      hostname: "other-host",
      observedAt: "2026-12-15T13:00:00.000Z",
    });
    await checkout(repo, "claude-code:dead", "/gone", {
      removed: true,
      observedAt: "2026-12-15T18:00:00.000Z",
    });
    await checkout(repo, "claude-code:root", "/root-live");
    await checkout(repo, "cursor:grand", "/grand");

    await repo.upsertLinks(
      {
        agentKey: "codex:child",
        observedAt: "2026-12-15T11:00:00.000Z",
        links: [
          {
            kind: "pr",
            ref: "shepherdjerred/monorepo#1",
            title: "Live tree",
            url: "https://github.com/shepherdjerred/monorepo/pull/1",
          },
          { kind: "plan", ref: "plan-1", title: "Plan" },
          { kind: "tracker_issue", ref: "AI-1", title: "Issue" },
        ],
      },
      NOW,
    );
    await repo.upsertLinks(
      {
        agentKey: "cursor:grand",
        observedAt: "2026-12-15T12:30:00.000Z",
        links: [{ kind: "session_archive", ref: "sess-1", title: "Archive" }],
      },
      NOW,
    );
    await repo.upsertLinks(
      {
        agentKey: "claude-code:root",
        observedAt: "2026-12-15T10:00:00.000Z",
        links: [
          { kind: "artifact", ref: "art-1", title: "Artifact" },
          { kind: "commit", ref: "abc", title: "Commit" },
        ],
      },
      NOW,
    );
    await repo.upsertLinks(
      {
        agentKey: "claude-code:dead",
        observedAt: "2026-12-15T09:00:00.000Z",
        links: [
          {
            kind: "pr",
            ref: "shepherdjerred/monorepo#2",
            title: "Older",
            url: "https://github.com/shepherdjerred/monorepo/pull/2",
            status: "closed",
          },
          {
            kind: "pr",
            ref: "shepherdjerred/monorepo#1",
            title: "Dead copy",
            url: "https://github.com/shepherdjerred/monorepo/pull/1",
          },
        ],
      },
      NOW,
    );
    await repo.upsertLinks(
      {
        agentKey: "codex:dead-child",
        observedAt: "2026-12-15T12:00:00.000Z",
        links: [
          {
            kind: "pr",
            ref: "shepherdjerred/monorepo#2",
            title: "Newer",
            url: "https://github.com/shepherdjerred/monorepo/pull/2",
            status: "open",
          },
        ],
      },
      NOW,
    );

    const ownership = AgentOwnershipOutputSchema.parse(
      await repo.getAgentOwnership("claude-code:root"),
    );
    expect(ownership.rootLive).toBe(true);
    expect(ownership.root.key).toBe("claude-code:root");
    expect(ownership.children.map((child) => child.key)).toEqual([
      "codex:child",
    ]);
    expect(ownership.worktrees.map((item) => item.path).toSorted()).toEqual([
      "/grand",
      "/root-live",
      "/shared",
    ]);
    expect(ownership.worktrees.every((item) => item.agentKey.length > 0)).toBe(
      true,
    );
    expect(ownership.links.map((item) => item.refId).toSorted()).toEqual([
      "art-1",
      "plan-1",
      "sess-1",
      "shepherdjerred/monorepo#1",
    ]);

    const childOwnership = AgentOwnershipOutputSchema.parse(
      await repo.getAgentOwnership("codex:child"),
    );
    expect(childOwnership.root.key).toBe("claude-code:root");
    expect(childOwnership.children.map((child) => child.key)).toEqual([
      "cursor:grand",
    ]);
    expect(
      childOwnership.worktrees.map((item) => item.path).toSorted(),
    ).toEqual(["/grand", "/shared"]);

    const deadOwnership = AgentOwnershipOutputSchema.parse(
      await repo.getAgentOwnership("claude-code:dead"),
    );
    expect(deadOwnership.rootLive).toBe(false);
    expect(deadOwnership.root.status).toBe("stale");

    const orphans = await repo.listOrphans({ kind: "worktree", limit: 50 });
    expect(orphans.kind).toBe("worktree");
    if (orphans.kind !== "worktree") return;
    expect(orphans.items).toEqual([
      {
        path: "/live-under-dead",
        hostname: "host",
        machineId: "machine",
        agentKey: "codex:dead-child",
        rootKey: "claude-code:dead",
        rootStatus: "stale",
      },
      {
        path: "/only-dead",
        hostname: "host",
        machineId: "machine",
        agentKey: "codex:dead-child",
        rootKey: "claude-code:dead",
        rootStatus: "stale",
      },
      {
        path: "/only-dead",
        hostname: "other-host",
        machineId: "other-machine",
        agentKey: "claude-code:dead",
        rootKey: "claude-code:dead",
        rootStatus: "stale",
      },
    ]);
    const limited = await repo.listOrphans({ kind: "worktree", limit: 1 });
    expect(limited.kind === "worktree" && limited.items).toHaveLength(1);

    const pullRequests = await repo.listOrphans({ kind: "pr" });
    expect(pullRequests).toEqual({
      kind: "pr",
      items: [
        {
          refId: "shepherdjerred/monorepo#2",
          title: "Newer",
          url: "https://github.com/shepherdjerred/monorepo/pull/2",
          status: "open",
          agentKeys: ["claude-code:dead", "codex:dead-child"],
          rootKeys: ["claude-code:dead"],
        },
      ],
    });

    expect(await repo.getAgentOwnership("claude-code:missing")).toBeNull();
  });
});
