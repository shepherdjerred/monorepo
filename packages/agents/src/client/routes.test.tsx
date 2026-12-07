import type {
  AgentProfile,
  AgentRecord,
  DiscoverAgentsOutput,
  ListAgentsOutput,
} from "#shared/contract.ts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { createTRPCClient, httpBatchLink } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { renderToString } from "react-dom/server";
import { describe, expect, test } from "vitest";
import type { AppRouter } from "@shepherdjerred/agents/router.ts";
import {
  buildReachCommand,
  buildSendCommand,
  countProfileLinks,
  describeSnapshotChanges,
  groupAgentLinks,
  machineGroupOf,
} from "./format.ts";
import { createAppRouter } from "./routes.tsx";
import { TRPCProvider } from "./trpc.ts";

const NOW_ISO = "2026-12-06T20:00:00.000Z";
const EARLIER_ISO = "2026-12-06T19:45:00.000Z";
const AGENT_ID_1 = "11111111-1111-4111-8111-111111111111";
const AGENT_ID_2 = "22222222-2222-4222-8222-222222222222";
const PR_LINK_ID = "33333333-3333-4333-8333-333333333333";
const DELIVERY_LINK_ID = "44444444-4444-4444-8444-444444444444";
const PLAN_ID = "55555555-5555-4555-8555-555555555555";
const WORKTREE_ID = "66666666-6666-4666-8666-666666666666";

const COORDINATOR_AGENT: AgentRecord = {
  id: AGENT_ID_1,
  key: "claude-code:sess-macbook-registry-01",
  kind: "agent",
  name: "Central Agent Registry Coordinator",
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
  },
  createdAt: EARLIER_ISO,
  updatedAt: NOW_ISO,
};

const KARPATHY_SUBAGENT: AgentRecord = {
  ...COORDINATOR_AGENT,
  id: AGENT_ID_2,
  key: "codex:sess-karpathy-backend-02",
  name: "Agents Backend Implementer",
  parentKey: COORDINATOR_AGENT.key,
  hostname: "karpathy",
  machineId: "karpathy-linux",
  platform: "linux",
  harness: "codex",
  harnessVersion: "0.91.0",
  model: "gpt-5.4",
  herdrCoreId: "karpathy",
  hcTerminal: "t4",
  hcAddress: "hc://karpathy/t4",
  herdrTabName: "Backend",
  metadata: {
    branch: "central-agent-registry",
    worktree: "/srv/herdr/worktrees/monorepo/central-agent-registry",
  },
};

const SAMPLE_PLAN = {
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
};

const COORDINATOR_PROFILE = {
  agent: COORDINATOR_AGENT,
  worktrees: [
    {
      id: WORKTREE_ID,
      agentId: AGENT_ID_1,
      agentKey: COORDINATOR_AGENT.key,
      hostname: "macbook",
      machineId: "macbook-pro-m4",
      path: "/Users/jerred/.herdr/worktrees/monorepo/central-agent-registry",
      repo: "shepherdjerred/monorepo",
      branch: "central-agent-registry",
      headSha: "1a2b3c4d5e6f7890",
      dirty: true,
      createdByAgent: true,
      isHerdrPool: true,
      status: "active" as const,
      firstSeenAt: EARLIER_ISO,
      lastSeenAt: NOW_ISO,
      removedAt: null,
    },
  ],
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
  plans: [SAMPLE_PLAN],
  children: [KARPATHY_SUBAGENT],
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
    {
      id: "88888888-8888-4888-8888-888888888882",
      agentId: AGENT_ID_1,
      eventKind: "registered" as const,
      payload: {},
      recordedAt: EARLIER_ISO,
    },
  ],
  priority: {
    coreId: "macbook",
    terminalId: "t12",
    priority: "p0" as const,
    ended: false,
    revision: 2,
    updatedAt: NOW_ISO,
    title: "Central Agent Registry",
    machineName: "MacBook",
  },
} satisfies AgentProfile;

const LIST_DATA: ListAgentsOutput = {
  items: [COORDINATOR_AGENT, KARPATHY_SUBAGENT],
  nextCursor: null,
  total: 2,
};

const DISCOVER_DATA: DiscoverAgentsOutput = {
  query: "registry",
  hits: [
    {
      kind: "active_agent",
      id: AGENT_ID_1,
      title: COORDINATOR_AGENT.name,
      subtitle: "claude-code · macbook · central-agent-registry",
      agentKey: COORDINATOR_AGENT.key,
      ref: COORDINATOR_AGENT.key,
      url: null,
      excerpt: "claude-opus-4-6",
      timestamp: NOW_ISO,
      score: 100,
    },
    {
      kind: "plan",
      id: PLAN_ID,
      title: "Central Agent Metadata Registry Plan",
      subtitle: "/Users/jerred/.claude/plans/central-agent-registry.md",
      agentKey: COORDINATOR_AGENT.key,
      ref: PLAN_ID,
      url: "https://artifacts.sjer.red/art-registry-plan",
      excerpt: "256 bytes",
      timestamp: NOW_ISO,
      score: 72,
    },
    {
      kind: "transcript",
      id: "transcript-1",
      title: "Registry rollout transcript",
      subtitle: "claude-mirror",
      agentKey: COORDINATOR_AGENT.key,
      ref: "sess-macbook-registry-01",
      url: null,
      excerpt: "Fold brim-service into packages/agents",
      timestamp: NOW_ISO,
      score: 65,
    },
  ],
};

const TRANSCRIPT_DATA = {
  found: true,
  session: {
    id: 1,
    source: "claude-mirror",
    sourceId: "sess-macbook-registry-01",
    title: "Central Agent Metadata Registry Design",
    workspace: "/Users/jerred/.herdr/worktrees/monorepo/central-agent-registry",
    createdAt: EARLIER_ISO,
    updatedAt: NOW_ISO,
  },
  messages: [
    {
      role: "user",
      text: "Fold brim-service into packages/agents.",
      timestamp: EARLIER_ISO,
    },
    {
      role: "assistant",
      text: "Implemented unified Prisma schema and compatible Brim routes.",
      timestamp: NOW_ISO,
      toolName: "write_file",
    },
  ],
  totalMessages: 2,
  warnings: [],
};

const PLAN_CONTENT_DATA = {
  plan: SAMPLE_PLAN,
  content:
    "# Registry Rollout\n\n- Unified PostgreSQL tables\n- `packages/agents` UI\n",
  encoding: "utf8" as const,
};

const BRIM_OVERVIEW_DATA = {
  collector: {
    device: "macbook" as const,
    collectedAt: 818_280_000,
    expiresAt: 999_999_999,
  },
  quotas: [
    {
      provider: "claude-code" as const,
      status: "current" as const,
      snapshot: {
        provider: "claude-code" as const,
        accountLabel: "jerred@sjer.red",
        plan: { name: "Max 20x", monthlyCostUSD: 200 },
        sourceTimestamp: 818_280_000,
        windows: [
          {
            id: "5h",
            label: "5-hour rolling",
            kind: { rolling: { durationSeconds: 18_000 } },
            usedPercent: 42,
            resetAt: 818_287_200,
            sourceTimestamp: 818_280_000,
          },
        ],
      },
    },
  ],
  billing: [
    {
      platform: "anthropic" as const,
      status: "current" as const,
      snapshot: {
        platform: "anthropic" as const,
        workspaceNames: ["Personal"],
        monthlySpend: 38.4,
        projectedSpend: 92.1,
        sourceTimestamp: 818_280_000,
        creditsRemaining: 120,
        creditGrants: [],
      },
    },
  ],
  quotaHistory: [],
  archive: {
    lastSuccessfulSyncAt: NOW_ISO,
    devices: [
      {
        machineId: "macbook-pro-m4",
        displayName: "MacBook Pro",
        lastArchivedAt: NOW_ISO,
        lastIndexedAt: NOW_ISO,
      },
    ],
  },
};

const BRIM_PRIORITIES_DATA = {
  priorities: [
    {
      coreId: "macbook",
      terminalId: "t12",
      priority: "p0" as const,
      ended: false,
      revision: 2,
      updatedAt: NOW_ISO,
      title: "Central Agent Registry",
      machineName: "MacBook",
    },
  ],
};

function createTestContext() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, retryOnMount: false, staleTime: Infinity },
    },
  });
  const trpcClient = createTRPCClient<AppRouter>({
    links: [httpBatchLink({ url: "http://localhost/trpc" })],
  });
  const trpc = createTRPCOptionsProxy<AppRouter>({
    client: trpcClient,
    queryClient,
  });
  return { queryClient, trpcClient, trpc };
}

async function renderRoute(
  url: string,
  seed?: (ctx: ReturnType<typeof createTestContext>) => Promise<void> | void,
): Promise<string> {
  const ctx = createTestContext();
  await seed?.(ctx);
  const router = createAppRouter(
    createMemoryHistory({ initialEntries: [url] }),
  );
  await router.load();
  return renderToString(
    <QueryClientProvider client={ctx.queryClient}>
      <TRPCProvider trpcClient={ctx.trpcClient} queryClient={ctx.queryClient}>
        <RouterProvider router={router} />
      </TRPCProvider>
    </QueryClientProvider>,
  );
}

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
    expect(machineGroupOf(KARPATHY_SUBAGENT)).toBe("karpathy");
    expect(buildReachCommand(COORDINATOR_AGENT)).toBe(
      "toolkit agent reach claude-code:sess-macbook-registry-01",
    );
    expect(buildSendCommand(COORDINATOR_AGENT)).toContain(
      "hc send hc://macbook/t12",
    );
    expect(describeSnapshotChanges(COORDINATOR_PROFILE.snapshots[0]!)).toEqual([
      "model: claude-sonnet-4-6 → claude-opus-4-6",
    ]);
  });
});

describe("Agents standalone UI routes", () => {
  test("renders shell, sidebar items, and Fleet view grouped by machine with link counts", async () => {
    const html = await renderRoute("/", ({ queryClient, trpc }) => {
      queryClient.setQueryData(
        trpc.agents.list.queryKey({ activeOnly: true, limit: 100 }),
        LIST_DATA,
      );
      queryClient.setQueryData(
        trpc.agents.byKey.queryKey({ key: COORDINATOR_AGENT.key }),
        COORDINATOR_PROFILE,
      );
    });

    expect(html).toContain("ui-shell");
    expect(html).toContain("Fleet (Now)");
    expect(html).toContain("Discover &amp; Archive");
    expect(html).toContain("Quotas &amp; Priorities");
    expect(html).toContain("MacBook");
    expect(html).toContain("Karpathy");
    expect(html).toContain("Central Agent Registry Coordinator");
    expect(html).toContain("claude-opus-4-6");
    expect(html).toContain("hc://macbook/t12");
    expect(html).toContain(
      "toolkit agent reach claude-code:sess-macbook-registry-01",
    );
    expect(html).toContain("Deliveries");
    expect(html).toContain("Plans");
  });

  test("renders filtered Fleet empty state and error state", async () => {
    const emptyHtml = await renderRoute(
      "/?machine=cluster",
      ({ queryClient, trpc }) => {
        queryClient.setQueryData(
          trpc.agents.list.queryKey({ activeOnly: true, limit: 100 }),
          LIST_DATA,
        );
      },
    );
    expect(emptyHtml).toContain("No agents match the current filters.");

    const errorHtml = await renderRoute("/", ({ queryClient, trpc }) => {
      const key = trpc.agents.list.queryKey({ activeOnly: true, limit: 100 });
      queryClient
        .getQueryCache()
        .build(queryClient, { queryKey: key })
        .setState({
          status: "error",
          error: new Error("Registry offline"),
          fetchStatus: "idle",
          errorUpdatedAt: Date.now(),
        });
    });
    expect(errorHtml).toContain("Failed to load fleet: Registry offline");
  });

  test("renders Discover & Archive results categorized by kind", async () => {
    const promptHtml = await renderRoute("/archive");
    expect(promptHtml).toContain("Discover &amp; Archive");
    expect(promptHtml).toContain("Enter a query to search");

    const resultsHtml = await renderRoute(
      "/archive?q=registry",
      ({ queryClient, trpc }) => {
        queryClient.setQueryData(
          trpc.agents.discover.queryKey({
            query: "registry",
            includeTranscripts: true,
            includeHistorical: true,
            limit: 50,
          }),
          DISCOVER_DATA,
        );
      },
    );
    expect(resultsHtml).toContain("Active agents");
    expect(resultsHtml).toContain("Preserved plans");
    expect(resultsHtml).toContain("Archived transcripts");
    expect(resultsHtml).toContain("Central Agent Metadata Registry Plan");
    expect(resultsHtml).toContain("Registry rollout transcript");
  });

  test("renders Agent Detail overview, transcript, plans markdown, worktrees, links, and timeline tabs", async () => {
    const key = COORDINATOR_AGENT.key;
    const seedProfile = ({
      queryClient,
      trpc,
    }: ReturnType<typeof createTestContext>) => {
      queryClient.setQueryData(
        trpc.agents.byKey.queryKey({ key }),
        COORDINATOR_PROFILE,
      );
    };

    const overviewHtml = await renderRoute(
      `/a/${encodeURIComponent(key)}?tab=overview`,
      seedProfile,
    );
    expect(overviewHtml).toContain("Central Agent Registry Coordinator");
    expect(overviewHtml).toContain("subscription_quota");
    expect(overviewHtml).toContain("hc://macbook/t12");
    expect(overviewHtml).toContain("Agents Backend Implementer");
    expect(overviewHtml).toContain("P0");

    const transcriptHtml = await renderRoute(
      `/a/${encodeURIComponent(key)}?tab=transcript`,
      (ctx) => {
        seedProfile(ctx);
        ctx.queryClient.setQueryData(
          ctx.trpc.agents.transcript.queryKey({
            agentKey: key,
            limit: 500,
            offset: 0,
          }),
          TRANSCRIPT_DATA,
        );
      },
    );
    expect(transcriptHtml).toContain("Fold brim-service into packages/agents.");
    expect(transcriptHtml).toContain("write_file");

    const plansHtml = await renderRoute(
      `/a/${encodeURIComponent(key)}?tab=plans&planId=${PLAN_ID}`,
      (ctx) => {
        seedProfile(ctx);
        ctx.queryClient.setQueryData(
          ctx.trpc.agents.planContent.queryKey({ planId: PLAN_ID }),
          PLAN_CONTENT_DATA,
        );
      },
    );
    expect(plansHtml).toContain("<h1>Registry Rollout</h1>");
    expect(plansHtml).toContain("<code>packages/agents</code>");

    const worktreesHtml = await renderRoute(
      `/a/${encodeURIComponent(key)}?tab=worktrees`,
      seedProfile,
    );
    expect(worktreesHtml).toContain("createdByAgent");
    expect(worktreesHtml).toContain("1a2b3c4d5e");

    const linksHtml = await renderRoute(
      `/a/${encodeURIComponent(key)}?tab=links`,
      seedProfile,
    );
    expect(linksHtml).toContain("Issues &amp; Forum");
    expect(linksHtml).toContain("Incidents &amp; Alerts");
    expect(linksHtml).toContain("PRs &amp; Transitive Deliveries");
    expect(linksHtml).toContain("via shepherdjerred/monorepo#5201");
    expect(linksHtml).toContain("rel-agents-20261206");
    expect(linksHtml).toContain("LLM Traces");
    expect(linksHtml).toContain(
      "https://hub.sjer.red/traces/trace-9f8e7d6c5b4a",
    );

    const timelineHtml = await renderRoute(
      `/a/${encodeURIComponent(key)}?tab=timeline`,
      seedProfile,
    );
    expect(timelineHtml).toContain("Metadata changed");
    expect(timelineHtml).toContain("claude-sonnet-4-6 → claude-opus-4-6");
  });

  test("renders empty transcript and Quotas & Priorities route", async () => {
    const emptyTranscriptHtml = await renderRoute(
      `/a/${encodeURIComponent(COORDINATOR_AGENT.key)}?tab=transcript`,
      ({ queryClient, trpc }) => {
        queryClient.setQueryData(
          trpc.agents.byKey.queryKey({ key: COORDINATOR_AGENT.key }),
          COORDINATOR_PROFILE,
        );
        queryClient.setQueryData(
          trpc.agents.transcript.queryKey({
            agentKey: COORDINATOR_AGENT.key,
            limit: 500,
            offset: 0,
          }),
          {
            found: false,
            session: null,
            messages: [],
            totalMessages: 0,
            warnings: [],
          },
        );
      },
    );
    expect(emptyTranscriptHtml).toContain(
      "No archived transcript is available for this agent yet.",
    );

    const html = await renderRoute("/quotas", ({ queryClient, trpc }) => {
      queryClient.setQueryData(
        trpc.brim.overview.queryKey({ includeQuotaHistory: false }),
        BRIM_OVERVIEW_DATA,
      );
      queryClient.setQueryData(
        trpc.brim.priorities.queryKey(),
        BRIM_PRIORITIES_DATA,
      );
    });

    expect(html).toContain("Quotas &amp; Priorities");
    expect(html).toContain("Claude Code");
    expect(html).toContain("5-hour rolling");
    expect(html).toContain("$38.40");
    expect(html).toContain("MacBook Pro");
    expect(html).toContain("hc://macbook/t12");
  });
});
