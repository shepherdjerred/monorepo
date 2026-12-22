import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import {
  formatAgentList,
  formatAgentProfile,
  formatBackfillReport,
  formatDiscoverHits,
  formatLinks,
  formatTranscript,
  formatWhoami,
} from "#commands/agent-format.ts";
import {
  agentDiscover,
  agentLinkAdd,
  agentLinkList,
  agentList,
  agentPlan,
  agentShow,
  agentTranscript,
  type AgentRegistryLinkPort,
  type AgentRegistryReadPort,
} from "#commands/agent-ops.ts";
import { AgentsClient } from "#lib/agent/client.ts";
import {
  runAgentsBackfill,
  type BackfillSources,
} from "#lib/agent/backfill.ts";
import type {
  AgentProfile,
  AgentRecord,
  RegisterAgentExpandedInput,
} from "@shepherdjerred/agent-identity/registry-contract";
import { readRegisteredPlans } from "#lib/agent/state.ts";

const tempDirs: string[] = [];

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) {
    await rm(dir, { recursive: true, force: true });
  }
});

const AGENT: AgentRecord = {
  id: "11111111-1111-4111-8111-111111111111",
  key: "claude-code:sess-42",
  kind: "agent",
  name: "claude-code",
  initiator: "human",
  parentKey: null,
  launchId: "launch-42",
  hostname: "karpathy.local",
  machineId: "karpathy",
  platform: "darwin",
  harness: "claude-code",
  harnessVersion: "2.1.0",
  executable: null,
  model: "claude-opus-4-6",
  effort: "high",
  sessionId: "sess-42",
  sessionFile: "/Users/jerred/.claude/projects/repo/sess-42.jsonl",
  sessionLink: null,
  brimSessionId: null,
  costProvenance: null,
  herdrCoreId: "karpathy",
  hcTerminal: "t9",
  hcAddress: "karpathy/t9",
  herdrSpace: "sp-1",
  herdrSpaceName: "monorepo",
  herdrTab: "tb-1",
  herdrTabName: "agent",
  herdrPane: "p-1",
  status: "active",
  terminalState: "working",
  startedAt: "2026-12-06T00:00:00.000Z",
  lastHeartbeatAt: "2026-12-06T00:10:00.000Z",
  lastActivityAt: "2026-12-06T00:10:00.000Z",
  endedAt: null,
  exitReason: null,
  seenCount: 5,
  firstMetadata: {},
  metadata: {},
  createdAt: "2026-12-06T00:00:00.000Z",
  updatedAt: "2026-12-06T00:10:00.000Z",
};

const PROFILE: AgentProfile = {
  agent: AGENT,
  worktrees: [
    {
      id: "33333333-3333-4333-8333-333333333333",
      agentId: AGENT.id,
      agentKey: AGENT.key,
      hostname: "karpathy.local",
      machineId: "karpathy",
      path: "/repo/wt",
      repo: "shepherdjerred/monorepo",
      branch: "feat/registry",
      headSha: "abc123",
      dirty: false,
      createdByAgent: true,
      isHerdrPool: false,
      status: "active",
      firstSeenAt: "2026-12-06T00:00:00.000Z",
      lastSeenAt: "2026-12-06T00:10:00.000Z",
      removedAt: null,
    },
  ],
  links: [
    {
      id: "22222222-2222-4222-8222-222222222222",
      agentId: AGENT.id,
      kind: "tracker_issue",
      role: "assignee",
      refId: "AI-42",
      title: "Build registry CLI",
      url: "https://tracker.tailnet-1a49.ts.net/issues/AI-42",
      status: null,
      viaLinkId: null,
      metadata: {},
      createdAt: "2026-12-06T00:01:00.000Z",
      updatedAt: "2026-12-06T00:01:00.000Z",
    },
  ],
  linksByKind: {},
  plans: [
    {
      id: "44444444-4444-4444-8444-444444444444",
      agentId: AGENT.id,
      agentKey: AGENT.key,
      title: "Agent Registry Plan",
      sourcePath: "/Users/jerred/.claude/plans/registry.md",
      machineId: "karpathy",
      artifactId: null,
      artifactUrl: null,
      s3Key: `plans/v1/karpathy/claude-code:sess-42/${"b".repeat(64)}.md.age`,
      sha256: "b".repeat(64),
      bytes: 42,
      createdAt: "2026-12-06T00:02:00.000Z",
      updatedAt: "2026-12-06T00:02:00.000Z",
    },
  ],
  children: [],
  snapshots: [],
  priority: null,
  usage: null,
};

function mockReadClient(): AgentRegistryReadPort {
  return {
    list: async () => ({
      items: [AGENT],
      nextCursor: null,
      total: 1,
      countsByKey: {},
      prioritiesByKey: {},
      topLinksByKey: {},
      usageByKey: {},
    }),
    discover: async (input) => ({
      query: input.query,
      hits: [
        {
          kind: "active_agent",
          id: AGENT.id,
          title: AGENT.key,
          subtitle: "karpathy",
          agentKey: AGENT.key,
          ref: "AI-42",
          url: null,
          excerpt: "building registry CLI",
          timestamp: AGENT.lastHeartbeatAt,
          score: 99,
        },
      ],
    }),
    byKey: async () => PROFILE,
    resolveTarget: async () => ({
      parsed: { kind: "tracker_issue", refId: "AI-42" },
      agents: [AGENT],
      primaryAgent: AGENT,
      matchedVia: "tracker_issue",
    }),
    transcript: async () => ({
      found: true,
      session: {
        id: 1,
        source: "claude",
        sourceId: "sess-42",
        title: "Build registry",
        workspace: "/repo/wt",
        createdAt: "2026-12-06T00:00:00.000Z",
        updatedAt: "2026-12-06T00:10:00.000Z",
      },
      messages: [
        { role: "user", text: "msg-1", timestamp: "2026-12-06T00:01:00.000Z" },
        {
          role: "assistant",
          text: "msg-2",
          timestamp: "2026-12-06T00:02:00.000Z",
        },
        { role: "user", text: "msg-3", timestamp: "2026-12-06T00:03:00.000Z" },
      ],
      totalMessages: 3,
      warnings: [],
    }),
    planContent: async () => {
      const firstPlan = PROFILE.plans[0];
      if (firstPlan === undefined) throw new Error("missing plan fixture");
      return {
        plan: firstPlan,
        content: "# Agent Registry Plan\n\nAll good.\n",
        encoding: "utf8" as const,
      };
    },
    listPlans: async () => ({ items: PROFILE.plans }),
  };
}

describe("toolkit agent subcommands", () => {
  test("ls, discover, show, transcript (--tail), and plan work and format cleanly", async () => {
    const client = mockReadClient();

    const listed = await agentList(client, {
      active: true,
      machine: "karpathy",
    });
    expect(listed.items).toHaveLength(1);
    expect(formatAgentList(listed.items)).toContain("claude-code:sess-42");

    const discovered = await agentDiscover(client, "registry", {
      active: true,
    });
    expect(discovered.hits).toHaveLength(1);
    expect(formatDiscoverHits(discovered.query, discovered.hits)).toContain(
      "[active_agent]",
    );

    const shown = await agentShow(client, "AI-42", {
      transcript: true,
      plans: true,
    });
    expect(shown.profile.agent.key).toBe(AGENT.key);
    expect(shown.transcript?.messages).toHaveLength(3);
    expect(shown.planContents).toHaveLength(1);
    const renderedProfile = formatAgentProfile(shown.profile, {
      transcript: shown.transcript,
      planContents: shown.planContents,
    });
    expect(renderedProfile).toContain("Agent Registry Plan");
    expect(renderedProfile).toContain("msg-3");

    const tailed = await agentTranscript(client, "AI-42", { tail: 2 });
    expect(tailed.messages.map((m) => m.text)).toEqual(["msg-2", "msg-3"]);
    expect(formatTranscript(tailed)).toContain("msg-2");

    const plan = await agentPlan(client, "AI-42");
    expect(plan.content).toContain("# Agent Registry Plan");

    const whoamiText = formatWhoami({
      key: AGENT.key,
      kind: "agent",
      name: "claude-code",
      metadata: {
        harness: "claude-code",
        harnessVersion: "2.1.0",
        model: "claude-opus-4-6",
        effort: "high",
        machineId: "karpathy",
        hcAddress: "karpathy/t9",
        herdrSpaceName: "monorepo",
        herdrTabName: "agent",
        worktree: "/repo/wt",
        branch: "feat/registry",
      },
    });
    expect(whoamiText).toContain("claude-code 2.1.0");
    expect(whoamiText).toContain("effort: high");
  });

  test("link add registers link on packages/agents and records --plan in plans.json", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "agent-link-"));
    tempDirs.push(dir);
    const plansFile = path.join(dir, "plans.json");
    const planPath = path.join(dir, "my-plan.md");
    await Bun.write(planPath, "# My Plan\n");

    const registered: RegisterAgentExpandedInput[] = [];
    const linkClient: AgentRegistryLinkPort = {
      register: async (input) => {
        registered.push(input);
        return {
          agent: AGENT,
          created: false,
          snapshotRecorded: false,
          linksUpserted: input.links?.length ?? 0,
        };
      },
      upsertLinks: async (input) => ({
        agentKey: input.agentKey,
        links: PROFILE.links,
      }),
      byKey: async () => PROFILE,
      resolveTarget: async () => ({
        parsed: { kind: "agent_key", agentKey: AGENT.key },
        agents: [AGENT],
        primaryAgent: AGENT,
        matchedVia: "agent_key",
      }),
    };

    const added = await agentLinkAdd(linkClient, {
      kind: "tracker_issue",
      refId: "AI-42",
      role: "owner",
      title: "Registry CLI",
      planPath,
      plansFile,
      agent: {
        key: AGENT.key,
        kind: "agent",
        name: "claude-code",
        metadata: { harness: "claude-code", sessionId: "sess-42" },
      },
    });

    expect(added.linksAdded).toBe(2);
    expect(added.planRecorded).toBe(path.resolve(planPath));
    expect(registered[0]?.links).toHaveLength(2);

    const storedPlans = await readRegisteredPlans(plansFile);
    expect(storedPlans).toHaveLength(1);
    expect(storedPlans[0]).toMatchObject({
      path: path.resolve(planPath),
      agentKey: AGENT.key,
    });

    const links = await agentLinkList(linkClient, AGENT.key);
    expect(links.links).toHaveLength(1);
    expect(formatLinks(links.links)).toContain("AI-42");
  });

  test("backfill imports Tracker, Incidents, and Artifacts and supports --dry-run", async () => {
    const sources: BackfillSources = {
      trackerUrl: "https://tracker.tailnet-1a49.ts.net",
      hubUrl: "https://hub.tailnet-1a49.ts.net",
      artifactsUrl: "https://artifacts.tailnet-1a49.ts.net",
      listActors: async () => [
        {
          key: "codex:s1",
          kind: "agent",
          name: "codex",
          metadata: { harness: "codex", model: "gpt-5.4" },
        },
      ],
      listIssues: async () => [
        {
          identifier: "AI-10",
          title: "Fix pipeline",
          creator: { key: "codex:s1", kind: "agent", name: "codex" },
          assignee: {
            key: "claude-code:s2",
            kind: "agent",
            name: "claude-code",
          },
        },
      ],
      listForumPosts: async () => [
        {
          identifier: "FM-3",
          title: "Rollout discussion",
          creator: { key: "codex:s1", kind: "agent", name: "codex" },
        },
      ],
      listIncidents: async () => [
        {
          ref: "INC-7",
          title: "Main red",
          status: "resolved",
          commander: {
            key: "claude-code:s2",
            kind: "agent",
            name: "claude-code",
          },
        },
      ],
      listArtifacts: async () => [
        {
          id: "art-1",
          title: "Architecture diagram",
          boardSlug: "design",
          publisherKey: "codex:s1",
          publisherName: "codex",
          publisherKind: "agent",
        },
      ],
    };

    const calls: RegisterAgentExpandedInput[] = [];
    const client = {
      register: async (input: RegisterAgentExpandedInput) => {
        calls.push(input);
        return {
          agent: AGENT,
          created: true,
          snapshotRecorded: true,
          linksUpserted: input.links?.length ?? 0,
        };
      },
    };

    const dry = await runAgentsBackfill(sources, client, { dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(dry.agentsRegistered).toBe(2);
    expect(dry.linksUpserted).toBe(5);
    expect(calls).toHaveLength(0);
    expect(formatBackfillReport(dry)).toContain("Backfill dry-run");

    const live = await runAgentsBackfill(sources, client, { dryRun: false });
    expect(live.agentsRegistered).toBe(2);
    expect(live.linksUpserted).toBe(5);
    expect(calls).toHaveLength(2);
  });
});

describe("toolkit agent ls enrichments", () => {
  test("agentList preserves prioritiesByKey, topLinksByKey, and usageByKey over tRPC", async () => {
    const payload = {
      items: [AGENT],
      nextCursor: null,
      total: 1,
      countsByKey: {
        [AGENT.key]: {
          issues: 1,
          incidents: 0,
          prs: 1,
          deliveries: 0,
          artifacts: 0,
          traces: 3,
          plans: 1,
        },
      },
      prioritiesByKey: { [AGENT.key]: "p1" },
      topLinksByKey: {
        [AGENT.key]: [
          {
            kind: "tracker_issue",
            role: "assignee",
            refId: "AI-42",
            title: "Build registry CLI",
            url: "https://tracker.tailnet-1a49.ts.net/issues/AI-42",
            status: "in_progress",
          },
        ],
      },
      usageByKey: {
        [AGENT.key]: {
          turns: 4,
          inputTokens: 1000,
          cachedInputTokens: 200,
          cacheReadTokens: 100,
          cacheWriteTokens: 50,
          outputTokens: 300,
          reasoningTokens: 40,
          totalTokens: 1300,
          costUsd: 0.42,
          lastSeenAt: "2026-12-06T00:10:00.000Z",
          billingMode: "subscription",
          providers: ["anthropic"],
          models: ["claude-opus-4-6"],
        },
      },
    };
    const client = new AgentsClient({
      baseUrl: "https://agents.tailnet-1a49.ts.net",
      fetch: async () => Response.json({ result: { data: payload } }),
    });
    const listed = await agentList(client, { active: true });
    expect(listed.prioritiesByKey).toEqual(payload.prioritiesByKey);
    expect(listed.topLinksByKey).toEqual(payload.topLinksByKey);
    expect(listed.usageByKey).toEqual(payload.usageByKey);
  });
});
