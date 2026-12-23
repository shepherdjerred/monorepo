import { afterEach, describe, expect, test, vi } from "vitest";
import {
  OpenPullRequestInputSchema,
  type OpenPullRequest,
  type OpenPullRequestInput,
} from "@shepherdjerred/agent-identity/pr-ownership-contract";
import type { AgentRecord } from "@shepherdjerred/agent-identity/registry-contract";
import {
  prOrphansCommand,
  type PrOrphansAgentsPort,
} from "#commands/pr/ownership/orphans.ts";
import { makeMockAgentRecord } from "#test/lib/agent/mock-registry.ts";

function makePr(
  overrides: Partial<OpenPullRequestInput> & { number: number },
): OpenPullRequest {
  const num = String(overrides.number);
  return OpenPullRequestInputSchema.parse({
    title: `PR #${num}`,
    url: `https://github.com/shepherdjerred/monorepo/pull/${num}`,
    authorLogin: "shepherdjerred",
    draft: false,
    branch: `feat/pr-${num}`,
    baseRefName: "main",
    updatedAt: "2026-12-22T00:00:00.000Z",
    ...overrides,
  });
}

function makeAgentsPort(
  agents: readonly AgentRecord[],
  links: {
    refId: string;
    agent: AgentRecord;
    role?: string;
    status?: string;
  }[],
): PrOrphansAgentsPort {
  return {
    list: async () => ({
      items: [...agents],
      nextCursor: null,
      total: agents.length,
      countsByKey: {},
      prioritiesByKey: {},
      topLinksByKey: {},
      usageByKey: {},
    }),
    listLinksByKind: async () => ({
      items: links.map((link, index) => ({
        id: `22222222-2222-4222-8222-${String(index).padStart(12, "0")}`,
        agentId: link.agent.id,
        kind: "pr" as const,
        role: link.role ?? "owner",
        refId: link.refId,
        title: link.refId,
        url: null,
        status: link.status ?? "claimed",
        viaLinkId: null,
        metadata: {},
        createdAt: "2026-12-22T00:00:00.000Z",
        updatedAt: "2026-12-22T00:00:00.000Z",
        agent: link.agent,
      })),
    }),
    listWorktrees: async () => ({ items: [] }),
  };
}

afterEach(() => {
  process.exitCode = 0;
});

describe("toolkit pr orphans", () => {
  test("classifies all 5 states, overlays live hc state, ranks non-blocked candidates, and honors --include-exempt", async () => {
    const activeAgent = makeMockAgentRecord({
      key: "codex:scout-worker",
      status: "active",
      herdrCoreId: "karpathy",
      machineId: "karpathy",
      hcTerminal: "t1",
      hcAddress: "karpathy/t1",
      herdrSpaceName: "scout",
      herdrTabName: "billing",
      lastHeartbeatAt: "2026-12-22T12:00:00.000Z",
    });
    const blockedAgent = makeMockAgentRecord({
      id: "22222222-2222-4222-8222-222222222222",
      key: "antigravity:blocked-owner",
      status: "active", // Stale in registry; live hc ls shows blocked!
      herdrCoreId: "macbook",
      machineId: "macbook",
      hcTerminal: "t9",
      hcAddress: "t9",
      herdrSpaceName: "monorepo",
      lastHeartbeatAt: "2026-12-22T11:59:00.000Z",
    });
    const idleCandidate = makeMockAgentRecord({
      id: "33333333-3333-4333-8333-333333333333",
      key: "claude-code:homelab-idle",
      status: "idle",
      herdrCoreId: "karpathy",
      machineId: "karpathy",
      hcTerminal: "t2",
      hcAddress: "karpathy/t2",
      herdrSpaceName: "homelab",
      herdrTabName: "argocd",
      lastHeartbeatAt: "2026-12-22T12:00:00.000Z",
    });

    const openPrs = [
      makePr({
        number: 101,
        title: "fix(homelab): argocd sync drift",
        branch: "fix/homelab-argocd",
      }),
      makePr({
        number: 102,
        title: "feat(ci): queued autopilot batch",
        branch: "feat/queued",
      }),
      makePr({
        number: 103,
        title: "feat(ui): blocked owner PR",
        branch: "feat/blocked",
      }),
      makePr({
        number: 104,
        title: "feat(scout): active PR",
        branch: "feat/scout",
      }),
      makePr({
        number: 105,
        title: "chore(main): release 1.2.3",
        branch: "release-please--branches--main",
      }),
    ];

    const sharedDeps = {
      listMonorepoPrs: async () => ({ ok: true as const, prs: openPrs }),
      openAgentsClient: async () =>
        makeAgentsPort(
          [activeAgent, blockedAgent, idleCandidate],
          [
            { refId: "shepherdjerred/monorepo#103", agent: blockedAgent },
            { refId: "shepherdjerred/monorepo#104", agent: activeAgent },
          ],
        ),
      listMergeBatches: async () => [
        {
          id: "MB-77",
          state: "queued",
          queuePosition: 1,
          needsAction: false,
          members: [{ pr: 102 }],
        },
      ],
    };

    const outputs: string[] = [];
    const snapshot = await prOrphansCommand(
      {
        allRepos: false,
        includeExempt: false,
        failOnOrphan: true,
        json: false,
      },
      {
        ...sharedDeps,
        herdr: {
          list: async () => ({
            machines: ["karpathy"],
            terminals: [
              {
                address: "t9",
                bare: "t9",
                machine: null,
                app: "antigravity",
                state: "blocked",
                cwd: "/repo",
                where: null,
              },
            ],
          }),
          locations: async () => new Map(),
        },
        now: () => new Date("2026-12-22T12:00:10.000Z"),
        stdout: (line) => {
          outputs.push(line);
        },
      },
    );

    expect(snapshot.counts).toEqual({
      total: 5,
      orphan: 1,
      queue_autopilot: 1,
      owner_blocked: 1,
      active: 1,
      exempt: 1,
    });
    // Exempt excluded when includeExempt is false.
    expect(
      snapshot.items.map((i) => `${String(i.pr.number)}:${i.state}`),
    ).toEqual([
      "101:orphan",
      "102:queue_autopilot",
      "103:owner_blocked",
      "104:active",
    ]);
    // Homelab idle agent ranked #1 for PR #101; blocked agent excluded from suggestions.
    const orphanItem = snapshot.items[0];
    expect(orphanItem?.suggestions[0]?.key).toBe("claude-code:homelab-idle");
    expect(
      orphanItem?.suggestions.some(
        (s) => s.key === "antigravity:blocked-owner",
      ),
    ).toBe(false);
    // --fail-on-orphan sets exitCode = 1.
    expect(process.exitCode).toBe(1);
    const rendered = outputs[0] ?? "";
    expect(rendered).toContain("Orphans (1):");
    expect(rendered).toContain("Queue autopilot (1):");
    expect(rendered).toContain("Owner blocked (1):");
    expect(rendered).toContain("Active (1):");
    expect(rendered).not.toContain("Exempt (1):");

    // Including exempt shows all 5 items.
    process.exitCode = 0;
    const withExempt = await prOrphansCommand(
      {
        allRepos: false,
        includeExempt: true,
        failOnOrphan: false,
        json: true,
      },
      {
        ...sharedDeps,
        herdr: null,
        stdout: vi.fn(),
      },
    );
    expect(withExempt.items).toHaveLength(5);
    expect(process.exitCode).toBe(0);
  });
});

describe("toolkit pr orphans flags and degradation", () => {
  test("supports --all-repos, degrades gracefully when Hub Merge fails, and triggers --fail-on-orphan on urgent queue_autopilot", async () => {
    const warnings: string[] = [];
    const snapshot = await prOrphansCommand(
      {
        allRepos: true,
        includeExempt: false,
        failOnOrphan: true,
        json: true,
      },
      {
        listMonorepoPrs: async () => ({
          ok: true,
          prs: [makePr({ number: 200, title: "Queued urgent PR" })],
        }),
        listAllOwnerPrs: async () => ({
          ok: true,
          prs: [
            makePr({ number: 200, title: "Duplicate monorepo PR" }),
            makePr({
              repo: "shepherdjerred/dotfiles",
              number: 14,
              title: "feat: dotfiles tweak",
              url: "https://github.com/shepherdjerred/dotfiles/pull/14",
              labels: ["unowned-ok"],
            }),
          ],
        }),
        openAgentsClient: async () => makeAgentsPort([], []),
        listMergeBatches: async () => [
          {
            id: "MB-99",
            state: "needs-action",
            needsAction: true,
            members: [{ pr: 200 }],
          },
        ],
        herdr: null,
        stdout: vi.fn(),
        stderr: (line) => {
          warnings.push(line);
        },
      },
    );
    expect(snapshot.counts).toMatchObject({
      total: 2,
      orphan: 0,
      queue_autopilot: 1,
      exempt: 1,
    });
    expect(snapshot.hasUrgentOrphans).toBe(true);
    expect(process.exitCode).toBe(1);

    // Hub Merge unreachable degrades gracefully with warning.
    process.exitCode = 0;
    const degraded = await prOrphansCommand(
      {
        allRepos: false,
        includeExempt: false,
        failOnOrphan: false,
        json: true,
      },
      {
        listMonorepoPrs: async () => ({ ok: true, prs: [] }),
        openAgentsClient: async () => makeAgentsPort([], []),
        listMergeBatches: () => Promise.reject(new Error("ECONNREFUSED")),
        herdr: null,
        stdout: vi.fn(),
        stderr: (line) => {
          warnings.push(line);
        },
      },
    );
    expect(degraded.warnings[0]).toContain("Hub Merge unreachable");
    expect(warnings[0]).toContain("Hub Merge unreachable");
  });

  test("does not revive ended or launch-mismatched agents and preserves stale idle heartbeat timestamps", async () => {
    const endedPreviousOwner = makeMockAgentRecord({
      id: "44444444-4444-4444-8444-444444444441",
      key: "antigravity:old-ended-session",
      status: "ended",
      herdrCoreId: "macbook",
      machineId: "macbook",
      hcTerminal: "t5",
      hcAddress: "t5",
      launchId: "launch-old",
      lastHeartbeatAt: "2026-12-22T01:00:00.000Z",
    });
    const launchMismatchOwner = makeMockAgentRecord({
      id: "44444444-4444-4444-8444-444444444442",
      key: "antigravity:stale-launch-session",
      status: "idle",
      herdrCoreId: "macbook",
      machineId: "macbook",
      hcTerminal: "t6",
      hcAddress: "t6",
      launchId: "launch-old-t6",
      lastHeartbeatAt: "2026-12-22T01:00:00.000Z",
    });
    const staleIdleOwner = makeMockAgentRecord({
      id: "44444444-4444-4444-8444-444444444443",
      key: "codex:stale-idle-owner",
      status: "idle",
      herdrCoreId: "karpathy",
      machineId: "karpathy",
      hcTerminal: "t7",
      hcAddress: "karpathy/t7",
      launchId: "launch-t7",
      lastHeartbeatAt: "2026-12-22T02:00:00.000Z",
    });

    const snapshot = await prOrphansCommand(
      {
        allRepos: false,
        includeExempt: false,
        failOnOrphan: false,
        staleHours: 6,
        json: true,
      },
      {
        now: () => new Date("2026-12-22T12:00:00.000Z"),
        listMonorepoPrs: async () => ({
          ok: true,
          prs: [
            makePr({ number: 301, title: "Ended owner PR" }),
            makePr({
              number: 302,
              title: "Stale idle failing PR",
              checks: "FAILING",
            }),
            makePr({
              number: 303,
              title: "Mismatched launch idle failing PR",
              checks: "FAILING",
            }),
          ],
        }),
        openAgentsClient: async () =>
          makeAgentsPort(
            [endedPreviousOwner, launchMismatchOwner, staleIdleOwner],
            [
              {
                refId: "shepherdjerred/monorepo#301",
                agent: endedPreviousOwner,
              },
              { refId: "shepherdjerred/monorepo#302", agent: staleIdleOwner },
              {
                refId: "shepherdjerred/monorepo#303",
                agent: launchMismatchOwner,
              },
            ],
          ),
        listMergeBatches: async () => [],
        herdr: {
          list: async () => ({
            machines: ["karpathy"],
            terminals: [
              {
                address: "t5",
                bare: "t5",
                machine: null,
                app: "antigravity",
                state: "working",
                cwd: "/repo",
                where: null,
                labels: { "sj.usage.launch": "launch-new" },
              },
              {
                address: "t6",
                bare: "t6",
                machine: null,
                app: "antigravity",
                state: "working",
                cwd: "/repo",
                where: null,
                labels: { "sj.usage.launch": "launch-new-t6" },
              },
              {
                address: "karpathy/t7",
                bare: "t7",
                machine: "karpathy",
                app: "codex",
                state: "idle",
                cwd: "/repo",
                where: null,
                labels: { "sj.usage.launch": "launch-t7" },
              },
            ],
          }),
          locations: async () => new Map(),
        },
        stdout: vi.fn(),
        stderr: vi.fn(),
      },
    );

    const byPr = new Map(snapshot.items.map((item) => [item.pr.number, item]));
    expect(byPr.get(301)?.state).toBe("orphan");
    expect(byPr.get(302)?.state).toBe("owner_blocked");
    expect(byPr.get(303)?.state).toBe("owner_blocked");
  });
});
