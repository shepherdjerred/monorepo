import type {
  AgentProfile,
  AgentRecord,
  AgentUsageSummary,
} from "#shared/contract.ts";
import { describe, expect, test } from "vitest";
import {
  buildReachCommand,
  buildSendCommand,
  countProfileLinks,
  describeSnapshotChanges,
  formatMachineGroupLabel,
  groupAgentLinks,
  machineGroupOf,
  prioritySeverity,
} from "./format.ts";
import {
  agentDisplayName,
  formatCompactTokens,
  formatExactTokens,
  formatPriorityLabel,
  formatTopLinkLabel,
  formatUsageCost,
  formatUsageSummaryCompact,
  readAgentHerdrMeta,
} from "./usage-format.ts";

const NOW_ISO = "2026-12-06T20:00:00.000Z";
const EARLIER_ISO = "2026-12-06T19:45:00.000Z";
const AGENT_ID_1 = "11111111-1111-4111-8111-111111111111";
const PR_LINK_ID = "33333333-3333-4333-8333-333333333333";
const DELIVERY_LINK_ID = "44444444-4444-4444-8444-444444444444";
const PLAN_ID = "55555555-5555-4555-8555-555555555555";

const COORDINATOR_AGENT: AgentRecord = {
  id: AGENT_ID_1,
  key: "claude-code:sess-macbook-registry-01",
  kind: "agent",
  name: "Central Agent Registry Coordinator",
  initiator: "human",
  parentKey: null,
  launchId: null,
  hostname: "macbook",
  machineId: "macbook-pro-m4",
  platform: "darwin",
  harness: "claude-code",
  harnessVersion: "2.1.14",
  executable: "/usr/local/bin/claude",
  model: "claude-opus-4-6",
  effort: "high",
  sessionId: "sess-macbook-registry-01",
  sessionFile: "/Users/jerred/.claude/sessions/sess-macbook-registry-01.jsonl",
  sessionLink: null,
  brimSessionId: "brim-sess-macbook-01",
  costProvenance: "subscription_quota",
  herdrCoreId: "macbook",
  hcTerminal: "t12",
  hcAddress: "hc://macbook/t12",
  herdrSpace: "sp-monorepo",
  herdrSpaceName: "monorepo",
  herdrTab: "tab-registry",
  herdrTabName: "Registry",
  herdrPane: "pane-1",
  status: "active",
  terminalState: "running",
  startedAt: EARLIER_ISO,
  lastHeartbeatAt: NOW_ISO,
  lastActivityAt: NOW_ISO,
  endedAt: null,
  exitReason: null,
  seenCount: 12,
  firstMetadata: {},
  metadata: {
    branch: "central-agent-registry",
    worktree: "/Users/jerred/.herdr/worktrees/monorepo/central-agent-registry",
    herdrAgentName: "Hub Consolidation Lead",
    herdrPinned: true,
    herdrTask: "Consolidate Agents in Hub",
    herdrStatusOverride: "waiting_review",
  },
  createdAt: EARLIER_ISO,
  updatedAt: NOW_ISO,
};

const COORDINATOR_PROFILE = {
  agent: COORDINATOR_AGENT,
  worktrees: [],
  links: [
    {
      id: "77777777-7777-4777-8777-777777777771",
      agentId: AGENT_ID_1,
      kind: "tracker_issue" as const,
      role: "primary",
      refId: "AI-412",
      title: "Build Central Agent Metadata Registry",
      url: "https://tracker.sjer.red/issues/AI-412",
      status: "in_progress",
      viaLinkId: null,
      metadata: {},
      createdAt: EARLIER_ISO,
      updatedAt: NOW_ISO,
    },
    {
      id: "77777777-7777-4777-8777-777777777772",
      agentId: AGENT_ID_1,
      kind: "incident" as const,
      role: "responder",
      refId: "INC-14",
      title: "Delivery dispatch queue stalled",
      url: "https://incidents.sjer.red/INC-14",
      status: "mitigated",
      viaLinkId: null,
      metadata: {},
      createdAt: EARLIER_ISO,
      updatedAt: NOW_ISO,
    },
    {
      id: PR_LINK_ID,
      agentId: AGENT_ID_1,
      kind: "pr" as const,
      role: "authored",
      refId: "shepherdjerred/monorepo#5201",
      title: "feat(agents): canonical registry",
      url: "https://github.com/shepherdjerred/monorepo/pull/5201",
      status: "open",
      viaLinkId: null,
      metadata: {},
      createdAt: EARLIER_ISO,
      updatedAt: NOW_ISO,
    },
    {
      id: DELIVERY_LINK_ID,
      agentId: AGENT_ID_1,
      kind: "delivery" as const,
      role: "release",
      refId: "rel-agents-20261206",
      title: "agents release 20261206",
      url: "https://delivery.sjer.red/releases/rel-agents-20261206",
      status: "queued",
      viaLinkId: PR_LINK_ID,
      metadata: {},
      createdAt: EARLIER_ISO,
      updatedAt: NOW_ISO,
    },
    {
      id: "77777777-7777-4777-8777-777777777775",
      agentId: AGENT_ID_1,
      kind: "artifact" as const,
      role: "plan",
      refId: "art-registry-plan",
      title: "Architecture Plan",
      url: "https://artifacts.sjer.red/art-registry-plan",
      status: null,
      viaLinkId: null,
      metadata: {},
      createdAt: EARLIER_ISO,
      updatedAt: NOW_ISO,
    },
    {
      id: "77777777-7777-4777-8777-777777777776",
      agentId: AGENT_ID_1,
      kind: "trace" as const,
      role: "telemetry",
      refId: "trace-9f8e7d6c5b4a",
      title: "Registry bootstrap trace",
      url: null,
      status: null,
      viaLinkId: null,
      metadata: {},
      createdAt: EARLIER_ISO,
      updatedAt: NOW_ISO,
    },
  ],
  linksByKind: {},
  plans: [
    {
      id: PLAN_ID,
      agentId: AGENT_ID_1,
      agentKey: COORDINATOR_AGENT.key,
      title: "Central Agent Metadata Registry Plan",
      sourcePath: "/Users/jerred/.claude/plans/central-agent-registry.md",
      machineId: "macbook-pro-m4",
      artifactId: "art-registry-plan",
      artifactUrl: "https://artifacts.sjer.red/art-registry-plan",
      s3Key: "plans/macbook/central-agent-registry.md",
      sha256: "a".repeat(64),
      bytes: 256,
      createdAt: EARLIER_ISO,
      updatedAt: NOW_ISO,
    },
  ],
  children: [],
  snapshots: [
    {
      id: "88888888-8888-4888-8888-888888888881",
      agentId: AGENT_ID_1,
      eventKind: "metadata_changed" as const,
      payload: {
        changes: {
          model: { from: "claude-sonnet-4-6", to: "claude-opus-4-6" },
        },
      },
      recordedAt: NOW_ISO,
    },
  ],
  priority: null,
  usage: null,
} satisfies AgentProfile;

describe("format helpers", () => {
  test("groups PR links with nested transitive deliveries via viaLinkId", () => {
    const grouped = groupAgentLinks(COORDINATOR_PROFILE.links);
    expect(grouped.issuesAndForum).toHaveLength(1);
    expect(grouped.incidentsAndAlerts).toHaveLength(1);
    expect(grouped.artifacts).toHaveLength(1);
    expect(grouped.traces).toHaveLength(1);
    expect(grouped.prsWithDeliveries).toHaveLength(1);
    expect(grouped.prsWithDeliveries[0]?.pr.refId).toBe(
      "shepherdjerred/monorepo#5201",
    );
    expect(grouped.prsWithDeliveries[0]?.deliveries).toHaveLength(1);
    expect(grouped.prsWithDeliveries[0]?.deliveries[0]?.refId).toBe(
      "rel-agents-20261206",
    );
  });

  test("counts profile links, builds commands, and describes snapshot diffs", () => {
    expect(countProfileLinks(COORDINATOR_PROFILE)).toEqual({
      issues: 1,
      incidents: 1,
      prs: 1,
      deliveries: 1,
      artifacts: 1,
      traces: 1,
      plans: 1,
    });
    expect(machineGroupOf(COORDINATOR_AGENT)).toBe("macbook");
    expect(
      machineGroupOf({
        ...COORDINATOR_AGENT,
        hostname: "Jerred-Desktop",
        machineId: "jerred-desktop",
      }),
    ).toBe("desktop");
    expect(formatMachineGroupLabel("desktop")).toBe("Desktop");
    expect(
      machineGroupOf({
        ...COORDINATOR_AGENT,
        hostname: "jobs",
        machineId: "jobs",
      }),
    ).toBe("jobs");
    expect(formatMachineGroupLabel("jobs")).toBe("Jobs");
    expect(buildReachCommand(COORDINATOR_AGENT)).toBe(
      "toolkit agent reach claude-code:sess-macbook-registry-01",
    );
    expect(buildSendCommand(COORDINATOR_AGENT)).toContain(
      "hc send hc://macbook/t12",
    );
    expect(describeSnapshotChanges(COORDINATOR_PROFILE.snapshots[0]!)).toEqual([
      "model: claude-sonnet-4-6 → claude-opus-4-6",
    ]);
    expect(
      describeSnapshotChanges({
        id: "88888888-8888-4888-8888-888888888883",
        agentId: AGENT_ID_1,
        eventKind: "metadata_changed",
        payload: {
          changes: {
            branch: { before: "main", after: "agents-connected-graph" },
          },
        },
        recordedAt: NOW_ISO,
      }),
    ).toEqual(["branch: main → agents-connected-graph"]);
  });

  test("extracts Herdr metadata, display name, priorities, top link labels, and LLM usage", () => {
    expect(readAgentHerdrMeta(COORDINATOR_AGENT)).toEqual({
      customName: "Hub Consolidation Lead",
      task: "Consolidate Agents in Hub",
      pinned: true,
      statusOverride: "waiting_review",
    });
    expect(agentDisplayName(COORDINATOR_AGENT)).toBe("Hub Consolidation Lead");
    expect(agentDisplayName({ ...COORDINATOR_AGENT, metadata: {} })).toBe(
      "Central Agent Registry Coordinator",
    );

    expect(formatPriorityLabel("p0")).toBe("P0");
    expect(formatPriorityLabel("later")).toBe("Later");
    expect(formatPriorityLabel(null)).toBeNull();
    expect(prioritySeverity("later")).toBe("unknown");

    expect(
      formatTopLinkLabel({
        kind: "pr",
        role: "authored",
        refId: "shepherdjerred/monorepo#6643",
        title: null,
        url: null,
        status: "open",
      }),
    ).toBe("#6643");
    expect(
      formatTopLinkLabel({
        kind: "tracker_issue",
        role: "primary",
        refId: "AI-412",
        title: null,
        url: null,
        status: null,
      }),
    ).toBe("AI-412");

    expect(formatCompactTokens(237_100)).toBe("237.1K");
    expect(formatExactTokens(237_100)).toBe("237,100");
    expect(formatUsageCost(0.0042)).toBe("$0.0042");
    expect(formatUsageCost(1.48)).toBe("$1.48");

    const usage: AgentUsageSummary = {
      turns: 12,
      inputTokens: 120_000,
      cachedInputTokens: 80_000,
      cacheReadTokens: 80_000,
      cacheWriteTokens: 10_000,
      outputTokens: 15_000,
      reasoningTokens: 3000,
      totalTokens: 215_000,
      costUsd: 1.48,
      lastSeenAt: NOW_ISO,
      billingMode: "api",
      providers: ["anthropic"],
      models: ["claude-opus-4-6"],
    };
    expect(formatUsageSummaryCompact(usage)).toBe(
      "claude-opus-4-6 · 12 turns · 215K tok · $1.48",
    );
  });

  test("readAgentHerdrMeta fails loudly on malformed metadata while allowing absent fields", () => {
    expect(readAgentHerdrMeta({ ...COORDINATOR_AGENT, metadata: {} })).toEqual({
      customName: null,
      task: null,
      pinned: false,
      statusOverride: null,
    });
    expect(() =>
      readAgentHerdrMeta({
        ...COORDINATOR_AGENT,
        metadata: { herdrPinned: "not-a-boolean" },
      }),
    ).toThrow();
  });
});
