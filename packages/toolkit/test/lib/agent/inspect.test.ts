import type { AgentOwnership } from "@shepherdjerred/agent-identity/ownership-contract";
import type {
  AgentProfile,
  AgentRecord,
} from "@shepherdjerred/agent-identity/registry-contract";
import { afterEach, describe, expect, test, vi } from "vitest";
import { handleInspectSubcommand } from "#commands/agent/inspect.ts";
import {
  agentInspect,
  type AgentInspectClient,
} from "#lib/agent/herdr/inspect.ts";
import type { AgentUsage } from "#lib/agent/usage-types.ts";

function makeAgent(overrides: Partial<AgentRecord> = {}): AgentRecord {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    key: "codex:sess-42",
    kind: "agent",
    name: "codex",
    initiator: "human",
    parentKey: null,
    launchId: "launch-42",
    hostname: "macbook.local",
    machineId: "macbook",
    platform: "darwin",
    harness: "codex",
    harnessVersion: "0.42.0",
    executable: null,
    model: "gpt-5.4",
    effort: null,
    sessionId: "sess-42",
    sessionFile: null,
    sessionLink: null,
    brimSessionId: null,
    costProvenance: null,
    herdrCoreId: "macbook",
    hcTerminal: "t16w",
    hcAddress: "t16w",
    herdrSpace: "sp-1",
    herdrSpaceName: "monorepo",
    herdrTab: "tb-1",
    herdrTabName: "1",
    herdrPane: null,
    status: "active",
    terminalState: "working",
    startedAt: "2026-12-20T00:00:00.000Z",
    lastHeartbeatAt: "2026-12-20T00:10:00.000Z",
    lastActivityAt: "2026-12-20T00:10:00.000Z",
    endedAt: null,
    exitReason: null,
    seenCount: 4,
    firstMetadata: {},
    metadata: {},
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:10:00.000Z",
    ...overrides,
  };
}

function makeRegistryClient(agent: AgentRecord): AgentInspectClient {
  const profile: AgentProfile = {
    agent,
    worktrees: [],
    links: [],
    linksByKind: {},
    plans: [],
    children: [],
    snapshots: [],
    priority: { priority: "p1", revision: 2 },
    usage: null,
  };
  const ownership: AgentOwnership = {
    agent,
    root: agent,
    rootLive: agent.status !== "ended",
    children: [],
    worktrees: [],
    links: [],
    usage: null,
    subtreeUsage: null,
  };
  return {
    resolveTarget: async ({ target }) => ({
      parsed: { kind: "tracker_issue", refId: target },
      agents: [agent],
      primaryAgent: agent,
      matchedVia: "tracker_issue",
    }),
    byKey: async () => profile,
    ownership: async () => ownership,
  };
}

async function readSampleLocalUsage() {
  return {
    terminals: {
      t16w: {
        provider: "codex",
        sessionId: "sess-42",
        contextUsedPercent: 31,
        effort: "high",
        effortSource: "live" as const,
      },
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("agentInspect", () => {
  test("merges live local context % and effort when the resolved terminal is local", async () => {
    const agent = makeAgent();
    const readIds: string[][] = [];
    const result = await agentInspect(
      {
        client: makeRegistryClient(agent),
        hostname: "macbook.local",
        env: {},
        readUsage: async (ids) => {
          readIds.push([...ids]);
          return {
            terminals: {
              t16w: {
                provider: "codex",
                sessionId: "sess-42",
                model: "gpt-6.2-sol",
                modelSource: "live",
                effort: "high",
                effortSource: "live",
                contextUsedPercent: 47,
                costUsd: 0.1234,
                costKind: "api-equivalent",
                costScope: "session",
                limits: [{ id: "5h", label: "5-hour", usedPercent: 18 }],
              },
            },
          };
        },
      },
      "AI-42",
    );

    expect(readIds).toEqual([["t16w"]]);
    expect(result.local).toBe(true);
    expect(result.matchedVia).toBe("tracker_issue");
    expect(result.agent.model).toBe("gpt-6.2-sol");
    expect(result.agent.effort).toBe("high");
    expect(result.live).toEqual({
      terminalId: "t16w",
      contextUsedPercent: 47,
      effort: "high",
      effortSource: "live",
      model: "gpt-6.2-sol",
      modelSource: "live",
      costUsd: 0.1234,
      costKind: "api-equivalent",
      costScope: "session",
      limits: [{ id: "5h", label: "5-hour", usedPercent: 18 }],
      usage: {
        provider: "codex",
        model: "gpt-6.2-sol",
        modelSource: "live",
        effort: "high",
        effortSource: "live",
        contextUsedPercent: 47,
        costUsd: 0.1234,
        costKind: "api-equivalent",
        costScope: "session",
        limits: [{ id: "5h", label: "5-hour", usedPercent: 18 }],
      },
    });
  });

  test("skips local usage probing for remote or ended terminals and ignores mismatched session usage", async () => {
    const remoteAgent = makeAgent({
      hostname: "karpathy.local",
      machineId: "karpathy",
      herdrCoreId: "karpathy",
      hcAddress: "karpathy/t184",
      hcTerminal: "t184",
    });
    const readUsage = vi.fn(
      async (): Promise<{ terminals: Record<string, AgentUsage> }> => ({
        terminals: {},
      }),
    );

    const remoteRes = await agentInspect(
      {
        client: makeRegistryClient(remoteAgent),
        hostname: "macbook.local",
        env: {},
        readUsage,
      },
      "karpathy/t184",
    );
    expect(remoteRes.local).toBe(false);
    expect(remoteRes.live.terminalId).toBe("t184");
    expect(remoteRes.live.usage).toBeNull();
    expect(readUsage).not.toHaveBeenCalled();

    const endedAgent = makeAgent({ status: "ended" });
    const endedRes = await agentInspect(
      {
        client: makeRegistryClient(endedAgent),
        hostname: "macbook.local",
        env: {},
        readUsage,
      },
      "codex:sess-42",
    );
    expect(endedRes.local).toBe(true);
    expect(endedRes.live.usage).toBeNull();
    expect(readUsage).not.toHaveBeenCalled();

    const localAgent = makeAgent();
    const mismatchRes = await agentInspect(
      {
        client: makeRegistryClient(localAgent),
        hostname: "macbook.local",
        env: {},
        readUsage: async () => ({
          terminals: {
            t16w: {
              provider: "codex",
              sessionId: "different-session",
              contextUsedPercent: 99,
            },
          },
        }),
      },
      "codex:sess-42",
    );
    expect(mismatchRes.live.usage).toBeNull();
    expect(mismatchRes.live.contextUsedPercent).toBeNull();
  });
});

describe("agentInspect bare terminal resolution", () => {
  test("resolves bare local terminal IDs against localCore before global query hits and prints CLI JSON and text", async () => {
    const localAgent = makeAgent();
    const remoteAgent = makeAgent({
      key: "codex:karpathy-t16w",
      hostname: "karpathy.local",
      machineId: "karpathy",
      herdrCoreId: "karpathy",
      hcAddress: "karpathy/t16w",
      hcTerminal: "t16w",
    });
    const targets: string[] = [];
    const baseClient = makeRegistryClient(localAgent);
    const client: AgentInspectClient = {
      ...baseClient,
      resolveTarget: async ({ target }) => {
        targets.push(target);
        if (target === "macbook/t16w") {
          return {
            parsed: {
              kind: "hc_address",
              hcAddress: target,
              coreId: "macbook",
              terminalId: "t16w",
            },
            agents: [localAgent],
            primaryAgent: localAgent,
            matchedVia: "hc_address",
          };
        }
        return {
          parsed: { kind: "query", query: target },
          agents: [remoteAgent],
          primaryAgent: remoteAgent,
          matchedVia: "query",
        };
      },
    };

    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line) => {
      logs.push(String(line));
    });
    await handleInspectSubcommand(["t16w", "--json"], {
      openClient: async () => client,
      readUsage: readSampleLocalUsage,
      hostname: "macbook.local",
      env: {},
    });
    expect(targets).toEqual(["macbook/t16w"]);
    expect(JSON.parse(logs[0] ?? "")).toMatchObject({
      local: true,
      agent: { key: "codex:sess-42" },
      live: { contextUsedPercent: 31, effort: "high" },
    });

    await handleInspectSubcommand(["t16w"], {
      openClient: async () => client,
      readUsage: readSampleLocalUsage,
      hostname: "macbook.local",
      env: {},
    });
    expect(logs[1]).toContain("Live telemetry:");
    expect(logs[1]).toContain("Context:    31%");
    expect(logs[1]).toContain("Ownership:");

    const fallbackTargets: string[] = [];
    const fallbackClient: AgentInspectClient = {
      ...makeRegistryClient(remoteAgent),
      resolveTarget: async ({ target }) => {
        fallbackTargets.push(target);
        if (target === "macbook/t16w") {
          return {
            parsed: {
              kind: "hc_address",
              hcAddress: target,
              coreId: "macbook",
              terminalId: "t16w",
            },
            agents: [],
            primaryAgent: null,
            matchedVia: "none",
          };
        }
        return {
          parsed: { kind: "query", query: target },
          agents: [remoteAgent],
          primaryAgent: remoteAgent,
          matchedVia: "query",
        };
      },
    };
    const fallbackRes = await agentInspect(
      {
        client: fallbackClient,
        hostname: "macbook.local",
        env: {},
      },
      "t16w",
    );
    expect(fallbackTargets).toEqual(["macbook/t16w", "t16w"]);
    expect(fallbackRes.local).toBe(false);
    expect(fallbackRes.agent.key).toBe("codex:karpathy-t16w");
  });

  test("resolves remote Herdr machine alias (desktop -> jerred-desktop) and prefers active over stale entry", async () => {
    const staleEntry = makeAgent({
      key: "antigravity:desktop-t16w",
      hostname: "karpathy",
      machineId: "karpathy",
      herdrCoreId: "desktop",
      hcAddress: "desktop/t16w",
      status: "ended",
      lastHeartbeatAt: "2026-12-22T05:58:00.000Z",
    });
    const liveDesktop = makeAgent({
      key: "antigravity:jerred-desktop-t16w",
      hostname: "Jerred-Desktop",
      machineId: "jerred-desktop",
      herdrCoreId: "jerred-desktop",
      hcAddress: "t16w",
      platform: "win32",
      status: "active",
      lastHeartbeatAt: "2026-12-22T06:35:00.000Z",
    });
    const probedTargets: string[] = [];
    const client: AgentInspectClient = {
      ...makeRegistryClient(liveDesktop),
      resolveTarget: async ({ target }) => {
        probedTargets.push(target);
        if (target === "jerred-desktop/t16w") {
          return {
            parsed: {
              kind: "hc_address",
              hcAddress: target,
              coreId: "jerred-desktop",
              terminalId: "t16w",
            },
            agents: [liveDesktop],
            primaryAgent: liveDesktop,
            matchedVia: "hc_address",
          };
        }
        if (target === "desktop/t16w") {
          return {
            parsed: {
              kind: "hc_address",
              hcAddress: target,
              coreId: "desktop",
              terminalId: "t16w",
            },
            agents: [staleEntry],
            primaryAgent: staleEntry,
            matchedVia: "hc_address",
          };
        }
        return {
          parsed: { kind: "query", query: target },
          agents: [],
          primaryAgent: null,
          matchedVia: "none",
        };
      },
    };
    const result = await agentInspect(
      {
        client,
        hostname: "macbook.local",
        env: {},
        runner: async (args) => {
          expect(args).toEqual(["hc", "machine", "ls", "--json"]);
          return {
            exitCode: 0,
            stdout: JSON.stringify({
              machines: [
                {
                  name: "desktop",
                  host: "Jerred-Desktop",
                  target: "desktop",
                  id: "594d114a0c8d0e6f95a577acb3136ec3",
                },
              ],
            }),
            stderr: "",
          };
        },
      },
      "desktop/t16w",
    );
    expect(probedTargets).toContain("jerred-desktop/t16w");
    expect(result.agent.key).toBe("antigravity:jerred-desktop-t16w");
    expect(result.local).toBe(false);
  });
});
