import { afterEach, describe, expect, test, vi } from "vitest";
import {
  handleOrphansSubcommand,
  handleOwnershipSubcommand,
} from "#commands/agent-ownership-cli.ts";
import {
  AgentOrphansOutputSchema,
  type AgentOrphansOutput,
  type AgentOwnership,
} from "@shepherdjerred/agent-identity/ownership-contract";
import type { AgentRecord } from "@shepherdjerred/agent-identity/registry-contract";

const DEAD_AGENT: AgentRecord = {
  id: "11111111-1111-4111-8111-111111111111",
  key: "claude-code:sess-42",
  kind: "agent",
  name: "claude-code",
  initiator: "human",
  parentKey: null,
  launchId: null,
  hostname: "karpathy.local",
  machineId: "karpathy",
  platform: "darwin",
  harness: "claude-code",
  harnessVersion: null,
  executable: null,
  model: null,
  effort: null,
  sessionId: "sess-42",
  sessionFile: null,
  sessionLink: null,
  brimSessionId: null,
  costProvenance: null,
  herdrCoreId: null,
  hcTerminal: null,
  hcAddress: null,
  herdrSpace: null,
  herdrSpaceName: null,
  herdrTab: null,
  herdrTabName: null,
  herdrPane: null,
  status: "ended",
  terminalState: null,
  startedAt: "2026-12-15T00:00:00.000Z",
  lastHeartbeatAt: "2026-12-15T00:00:00.000Z",
  lastActivityAt: "2026-12-15T00:00:00.000Z",
  endedAt: "2026-12-15T01:00:00.000Z",
  exitReason: "ended",
  seenCount: 1,
  firstMetadata: {},
  metadata: {},
  createdAt: "2026-12-15T00:00:00.000Z",
  updatedAt: "2026-12-15T00:00:00.000Z",
};

const LIVE_AGENT: AgentRecord = {
  ...DEAD_AGENT,
  id: "22222222-2222-4222-8222-222222222222",
  key: "codex:live-1",
  name: "codex",
  harness: "codex",
  sessionId: "live-1",
  herdrCoreId: "karpathy",
  hcTerminal: "t5d",
  hcAddress: "karpathy/t5d",
  status: "active",
  endedAt: null,
  exitReason: null,
};

const BLOCKED_AGENT: AgentRecord = {
  ...LIVE_AGENT,
  id: "33333333-3333-4333-8333-333333333333",
  key: "antigravity:blocked-1",
  name: "antigravity",
  harness: "antigravity",
  sessionId: "blocked-1",
  hcTerminal: "t9a",
  hcAddress: "karpathy/t9a",
  status: "blocked",
};

const OWNERSHIP: AgentOwnership = {
  agent: DEAD_AGENT,
  root: DEAD_AGENT,
  rootLive: false,
  children: [],
  worktrees: [],
  links: [],
  usage: null,
  subtreeUsage: null,
};

const REGISTRY_ORPHANS: AgentOrphansOutput = {
  kind: "pr",
  items: [
    {
      refId: "shepherdjerred/monorepo#12",
      title: "Open me",
      url: "https://github.com/shepherdjerred/monorepo/pull/12",
      status: "open",
      agentKeys: [DEAD_AGENT.key],
      rootKeys: [DEAD_AGENT.key],
    },
  ],
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("toolkit agent ownership", () => {
  test("forwards the key and agents URL and prints registry JSON", async () => {
    const logs: unknown[] = [];
    vi.spyOn(console, "log").mockImplementation((line) => {
      logs.push(line);
    });
    let seenUrl: string | undefined;
    await handleOwnershipSubcommand(
      [
        "claude-code:sess-42",
        "--json",
        "--agents-url",
        "https://agents.example",
      ],
      async (baseUrl) => {
        seenUrl = baseUrl;
        return { ownership: async () => OWNERSHIP };
      },
    );
    expect(seenUrl).toBe("https://agents.example");
    expect(JSON.parse(String(logs[0]))).toEqual(OWNERSHIP);
  });

  test("rejects a key that is not an agent key", async () => {
    await expect(handleOwnershipSubcommand(["not a key"])).rejects.toThrow(
      /Invalid agent key/u,
    );
  });
});

const SAMPLE_OPEN_PRS = [
  {
    repo: "shepherdjerred/monorepo",
    number: 10,
    title: "Active PR",
    url: "https://github.com/shepherdjerred/monorepo/pull/10",
    authorLogin: "shepherdjerred",
    isBot: false,
    draft: false,
    branch: "feat/active",
    baseRefName: "main",
    mergeable: "MERGEABLE",
    checks: "PASSING",
    labels: [],
    updatedAt: "2026-12-22T00:00:00.000Z",
  },
  {
    repo: "shepherdjerred/monorepo",
    number: 11,
    title: "Blocked PR",
    url: "https://github.com/shepherdjerred/monorepo/pull/11",
    authorLogin: "shepherdjerred",
    isBot: false,
    draft: false,
    branch: "feat/blocked",
    baseRefName: "main",
    mergeable: "MERGEABLE",
    checks: "PASSING",
    labels: [],
    updatedAt: "2026-12-22T00:00:00.000Z",
  },
  {
    repo: "shepherdjerred/monorepo",
    number: 12,
    title: "Never-linked orphan PR",
    url: "https://github.com/shepherdjerred/monorepo/pull/12",
    authorLogin: "shepherdjerred",
    isBot: false,
    draft: false,
    branch: "feat/orphan",
    baseRefName: "main",
    mergeable: "MERGEABLE",
    checks: "PASSING",
    labels: [],
    updatedAt: "2026-12-22T00:00:00.000Z",
  },
  {
    repo: "shepherdjerred/monorepo",
    number: 13,
    title: "Release please",
    url: "https://github.com/shepherdjerred/monorepo/pull/13",
    authorLogin: "release-please[bot]",
    isBot: true,
    draft: false,
    branch: "release-please--branches--main",
    baseRefName: "main",
    mergeable: "MERGEABLE",
    checks: "PASSING",
    labels: [],
    updatedAt: "2026-12-22T00:00:00.000Z",
  },
];

describe("toolkit agent orphans", () => {
  test("uses the GitHub-first PR ownership classifier and emits AgentOrphansOutputSchema JSON", async () => {
    const logs: unknown[] = [];
    vi.spyOn(console, "log").mockImplementation((line) => {
      logs.push(line);
    });
    let seenUrl: string | undefined;
    await handleOrphansSubcommand(
      [
        "--kind",
        "pr",
        "--limit",
        "10",
        "--json",
        "--agents-url",
        "https://agents.example",
      ],
      {
        openClient: async (baseUrl) => {
          seenUrl = baseUrl;
          return {
            orphans: async () => REGISTRY_ORPHANS,
            list: async () => ({
              items: [DEAD_AGENT, LIVE_AGENT, BLOCKED_AGENT],
              nextCursor: null,
              total: 3,
              countsByKey: {},
              prioritiesByKey: {},
              topLinksByKey: {},
              usageByKey: {},
            }),
            listLinksByKind: async () => ({
              items: [
                {
                  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
                  agentId: LIVE_AGENT.id,
                  kind: "pr" as const,
                  role: "owner",
                  refId: "shepherdjerred/monorepo#10",
                  title: "Active PR",
                  url: "https://github.com/shepherdjerred/monorepo/pull/10",
                  status: "claimed",
                  viaLinkId: null,
                  metadata: {},
                  createdAt: "2026-12-22T00:00:00.000Z",
                  updatedAt: "2026-12-22T00:00:00.000Z",
                  agent: LIVE_AGENT,
                },
                {
                  id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
                  agentId: BLOCKED_AGENT.id,
                  kind: "pr" as const,
                  role: "owner",
                  refId: "shepherdjerred/monorepo#11",
                  title: "Blocked PR",
                  url: "https://github.com/shepherdjerred/monorepo/pull/11",
                  status: "claimed",
                  viaLinkId: null,
                  metadata: {},
                  createdAt: "2026-12-22T00:00:00.000Z",
                  updatedAt: "2026-12-22T00:00:00.000Z",
                  agent: BLOCKED_AGENT,
                },
              ],
            }),
            listWorktrees: async () => ({ items: [] }),
          };
        },
        listOpenPullRequestsDetailed: async () => ({
          ok: true,
          prs: SAMPLE_OPEN_PRS,
        }),
        listMergeBatches: async () => [],
      },
    );
    expect(seenUrl).toBe("https://agents.example");
    const parsed = AgentOrphansOutputSchema.parse(JSON.parse(String(logs[0])));
    expect(parsed).toEqual({
      kind: "pr",
      items: [
        {
          refId: "shepherdjerred/monorepo#12",
          title: "Never-linked orphan PR",
          url: "https://github.com/shepherdjerred/monorepo/pull/12",
          status: "orphan",
          agentKeys: [],
          rootKeys: [],
        },
        {
          refId: "shepherdjerred/monorepo#11",
          title: "Blocked PR",
          url: "https://github.com/shepherdjerred/monorepo/pull/11",
          status: "owner_blocked",
          agentKeys: [BLOCKED_AGENT.key],
          rootKeys: [BLOCKED_AGENT.key],
        },
      ],
    });
  });

  test("falls back to registry PR rows with a warning when gh fails", async () => {
    const logs: unknown[] = [];
    const errors: unknown[] = [];
    vi.spyOn(console, "log").mockImplementation((line) => {
      logs.push(line);
    });
    vi.spyOn(console, "error").mockImplementation((line) => {
      errors.push(line);
    });
    await handleOrphansSubcommand(["--kind", "pr", "--json"], {
      openClient: async () => ({ orphans: async () => REGISTRY_ORPHANS }),
      listOpenPullRequestsDetailed: async () => ({
        ok: false,
        warning:
          "gh pr list --state open failed for shepherdjerred/monorepo: down. Showing registry candidates.",
      }),
    });
    expect(String(errors[0])).toContain("Showing registry candidates");
    expect(JSON.parse(String(logs[0]))).toEqual(REGISTRY_ORPHANS);
  });

  test("does not call gh for worktree orphans", async () => {
    const logs: unknown[] = [];
    vi.spyOn(console, "log").mockImplementation((line) => {
      logs.push(line);
    });
    const listOpenPullRequestsDetailed = vi.fn();
    const worktrees: AgentOrphansOutput = { kind: "worktree", items: [] };
    await handleOrphansSubcommand(["--kind", "worktree", "--json"], {
      openClient: async () => ({ orphans: async () => worktrees }),
      listOpenPullRequestsDetailed,
    });
    expect(listOpenPullRequestsDetailed).not.toHaveBeenCalled();
    expect(JSON.parse(String(logs[0]))).toEqual(worktrees);
  });

  test("rejects a missing kind and a limit outside 1..200", async () => {
    await expect(handleOrphansSubcommand([])).rejects.toThrow(/--kind/u);
    await expect(
      handleOrphansSubcommand(["--kind", "pr", "--limit", "201"]),
    ).rejects.toThrow(/--limit/u);
  });
});
