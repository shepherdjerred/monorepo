import { afterEach, describe, expect, test, vi } from "vitest";
import {
  handleOrphansSubcommand,
  handleOwnershipSubcommand,
} from "#commands/agent-ownership-cli.ts";
import type {
  AgentOrphansOutput,
  AgentOwnership,
} from "@shepherdjerred/agent-identity/ownership-contract";
import type { AgentRecord } from "@shepherdjerred/agent-identity/registry-contract";

const AGENT: AgentRecord = {
  id: "11111111-1111-4111-8111-111111111111",
  key: "claude-code:sess-42",
  kind: "agent",
  name: "claude-code",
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
  updatedAt: "2026-12-15T01:00:00.000Z",
};

const OWNERSHIP: AgentOwnership = {
  agent: AGENT,
  root: AGENT,
  rootLive: false,
  children: [],
  worktrees: [],
  links: [],
  usage: null,
  subtreeUsage: null,
};

const ORPHANS: AgentOrphansOutput = {
  kind: "pr",
  items: [
    {
      refId: "shepherdjerred/monorepo#12",
      title: "Open me",
      url: "https://github.com/shepherdjerred/monorepo/pull/12",
      status: "open",
      agentKeys: [AGENT.key],
      rootKeys: [AGENT.key],
    },
    {
      refId: "shepherdjerred/monorepo#13",
      title: "Already merged",
      url: "https://github.com/shepherdjerred/monorepo/pull/13",
      status: "merged",
      agentKeys: [AGENT.key],
      rootKeys: [AGENT.key],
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

describe("toolkit agent orphans", () => {
  test("forwards kind and limit, and intersects PR rows with open pull requests", async () => {
    const logs: unknown[] = [];
    vi.spyOn(console, "log").mockImplementation((line) => {
      logs.push(line);
    });
    const seen: { kind: string; limit?: number | undefined }[] = [];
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
            orphans: async (input) => {
              seen.push(input);
              return ORPHANS;
            },
          };
        },
        listOpenPullRequests: async () => ({
          ok: true,
          numbers: new Set([12]),
        }),
      },
    );
    expect(seenUrl).toBe("https://agents.example");
    expect(seen).toEqual([{ kind: "pr", limit: 10 }]);
    expect(JSON.parse(String(logs[0]))).toEqual({
      kind: "pr",
      items: [ORPHANS.items[0]],
    });
  });

  test("prints registry PR rows with a warning when gh fails", async () => {
    const logs: unknown[] = [];
    const errors: unknown[] = [];
    vi.spyOn(console, "log").mockImplementation((line) => {
      logs.push(line);
    });
    vi.spyOn(console, "error").mockImplementation((line) => {
      errors.push(line);
    });
    await handleOrphansSubcommand(["--kind", "pr", "--json"], {
      openClient: async () => ({ orphans: async () => ORPHANS }),
      listOpenPullRequests: async () => ({
        ok: false,
        warning:
          "gh pr list --state open failed for shepherdjerred/monorepo: down. Showing registry candidates.",
      }),
    });
    expect(String(errors[0])).toContain("Showing registry candidates");
    expect(JSON.parse(String(logs[0]))).toEqual(ORPHANS);
  });

  test("does not call gh for worktree orphans", async () => {
    const logs: unknown[] = [];
    vi.spyOn(console, "log").mockImplementation((line) => {
      logs.push(line);
    });
    const listOpenPullRequests = vi.fn();
    const worktrees: AgentOrphansOutput = { kind: "worktree", items: [] };
    await handleOrphansSubcommand(["--kind", "worktree", "--json"], {
      openClient: async () => ({ orphans: async () => worktrees }),
      listOpenPullRequests,
    });
    expect(listOpenPullRequests).not.toHaveBeenCalled();
    expect(JSON.parse(String(logs[0]))).toEqual(worktrees);
  });

  test("rejects a missing kind and a limit outside 1..200", async () => {
    await expect(handleOrphansSubcommand([])).rejects.toThrow(/--kind/u);
    await expect(
      handleOrphansSubcommand(["--kind", "pr", "--limit", "201"]),
    ).rejects.toThrow(/--limit/u);
  });
});
