import type {
  AgentOwnership,
  AgentOwnershipLink,
  AgentProfile,
  AgentRecord,
  AgentUsageSummary,
  DiscoverHit,
  DispatchStatusResponse,
  ListAgentsOutput,
  WorktreeOrphan,
} from "@shepherdjerred/agents/contract";
import type { QueryClient } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createHubMountHarness,
  installHubJsdomGlobals,
} from "#client/test-mount.tsx";
import { opsFacetResponseSchema } from "#shared/ops-schema";
import {
  makeEmptyAgentList,
  makeTestPrLink,
} from "#test-fixtures/agent-fixtures";

import {
  agentByKeyQuery,
  agentOwnershipQuery,
  agentsLinksByKindQuery,
  agentsListQuery,
  agentsOrphansQuery,
  dispatchStatusQuery,
  hubGithubFacetQuery,
  hubMergeBatchesQuery,
} from "./api.ts";
import { agentsClientModule, createAgentsPaletteSearch } from "./client.tsx";
import { buildFleetLsCommand } from "./fleet-page.tsx";
import { countActiveFilters } from "./fleet-toolbar.tsx";

const GITHUB_FACET_SCHEMA = opsFacetResponseSchema("github");

vi.hoisted(() => {
  Reflect.set(globalThis, "matchMedia", () => ({
    matches: false,
    addEventListener: () => {
      // No-op in jsdom.
    },
    removeEventListener: () => {
      // No-op in jsdom.
    },
  }));
});

installHubJsdomGlobals();

const NOW_ISO = "2026-12-06T20:00:00.000Z";
const AGENT_ID = "11111111-1111-4111-8111-111111111111";
const PR_ID = "33333333-3333-4333-8333-333333333333";

const SAMPLE_AGENT: AgentRecord = {
  id: AGENT_ID,
  key: "claude-code:sess-hub-01",
  kind: "agent",
  name: "Hub Registry Coordinator",
  initiator: "human",
  parentKey: null,
  launchId: null,
  hostname: "macbook",
  machineId: "macbook-pro-m4",
  platform: "darwin",
  harness: "claude-code",
  harnessVersion: "2.1.14",
  executable: null,
  model: "claude-opus-4-6",
  effort: "high",
  sessionId: "sess-hub-01",
  sessionFile: null,
  sessionLink: null,
  brimSessionId: null,
  costProvenance: "subscription_quota",
  herdrCoreId: "macbook",
  hcTerminal: "t12",
  hcAddress: "hc://macbook/t12",
  herdrSpace: "sp-monorepo",
  herdrSpaceName: "monorepo",
  herdrTab: "tab-registry",
  herdrTabName: "Registry",
  herdrPane: null,
  status: "active",
  terminalState: "running",
  startedAt: NOW_ISO,
  lastHeartbeatAt: NOW_ISO,
  lastActivityAt: NOW_ISO,
  endedAt: null,
  exitReason: null,
  seenCount: 3,
  firstMetadata: {},
  metadata: {
    branch: "central-agent-registry",
    herdrAgentName: "Hub Consolidation Lead",
    herdrPinned: true,
    herdrTask: "Consolidate Agents and LLM views",
    herdrStatusOverride: "reviewing",
  },
  createdAt: NOW_ISO,
  updatedAt: NOW_ISO,
};

const SAMPLE_USAGE: AgentUsageSummary = {
  turns: 14,
  inputTokens: 96_000,
  cachedInputTokens: 60_000,
  cacheReadTokens: 60_000,
  cacheWriteTokens: 8500,
  outputTokens: 12_400,
  reasoningTokens: 2800,
  totalTokens: 176_900,
  costUsd: 1.24,
  lastSeenAt: NOW_ISO,
  billingMode: "api",
  providers: ["anthropic"],
  models: ["claude-opus-4-6"],
};

const SUBTREE_USAGE: AgentUsageSummary = {
  turns: 22,
  inputTokens: 154_000,
  cachedInputTokens: 91_000,
  cacheReadTokens: 91_000,
  cacheWriteTokens: 8500,
  outputTokens: 21_200,
  reasoningTokens: 4500,
  totalTokens: 274_700,
  costUsd: 2.15,
  lastSeenAt: NOW_ISO,
  billingMode: "mixed",
  providers: ["anthropic", "openai"],
  models: ["claude-opus-4-6", "gpt-5.4"],
};

const SAMPLE_PROFILE = {
  agent: SAMPLE_AGENT,
  worktrees: [],
  links: [
    {
      id: PR_ID,
      agentId: AGENT_ID,
      kind: "pr" as const,
      role: "authored",
      refId: "shepherdjerred/monorepo#5201",
      title: "feat(agents): hub integration",
      url: "https://github.com/shepherdjerred/monorepo/pull/5201",
      status: "open",
      viaLinkId: null,
      metadata: {},
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    },
    {
      id: "44444444-4444-4444-8444-444444444444",
      agentId: AGENT_ID,
      kind: "delivery" as const,
      role: "release",
      refId: "rel-hub-20261206",
      title: "alert-dashboard release",
      url: "https://delivery.sjer.red/releases/rel-hub-20261206",
      status: "queued",
      viaLinkId: PR_ID,
      metadata: {},
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    },
    {
      id: "55555555-5555-4555-8555-555555555551",
      agentId: AGENT_ID,
      kind: "trace" as const,
      role: "telemetry",
      refId: "trace-abc123def456",
      title: "Agent planning turn",
      url: null,
      status: null,
      viaLinkId: null,
      metadata: {},
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
    },
  ],
  linksByKind: {},
  plans: [],
  children: [],
  snapshots: [],
  priority: {
    coreId: "macbook",
    terminalId: "t12",
    priority: "p0" as const,
    ended: false,
    revision: 1,
    updatedAt: NOW_ISO,
    title: "Hub Consolidation Lead",
    machineName: "MacBook",
  },
  usage: SAMPLE_USAGE,
} satisfies AgentProfile;

const ROOT_ID = "22222222-2222-4222-8222-222222222222";
const CHILD_ID = "55555555-5555-4555-8555-555555555555";
const WORKTREE_ID = "66666666-6666-4666-8666-666666666666";
const ROOT_KEY = "claude-code:parent-root";
const CHILD_KEY = "codex:stopped-child";
const WORKTREE_PATH = "/repo/resource-graph";
const PR_URL = "https://github.com/shepherdjerred/monorepo/pull/6401";
const ORPHAN_WORKTREE_PATH = "/repo/orphan-checkout";
const ORPHAN_WORKTREE_AGENT = "codex:orphan-owner";
const ORPHAN_PR_AGENT = "claude-code:pr-owner";

function agentRecord(
  overrides: Partial<AgentRecord> & Pick<AgentRecord, "id" | "key" | "name">,
): AgentRecord {
  return { ...SAMPLE_AGENT, metadata: {}, ...overrides };
}

function ownershipLink(input: {
  readonly id: string;
  readonly kind: AgentOwnershipLink["kind"];
  readonly refId: string;
  readonly title: string;
  readonly url: string | null;
}): AgentOwnershipLink {
  return {
    id: input.id,
    agentId: AGENT_ID,
    agentKey: SAMPLE_AGENT.key,
    kind: input.kind,
    role: "authored",
    refId: input.refId,
    title: input.title,
    url: input.url,
    status: "open",
    viaLinkId: null,
    metadata: {},
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
  };
}

const MACHINE_AGENT_ID = "77777777-7777-4777-8777-777777777771";

const MACHINE_AGENT: AgentRecord = agentRecord({
  id: MACHINE_AGENT_ID,
  key: "temporal:wf-incident-commander-14",
  kind: "runner",
  name: "Incident Commander Workflow",
  initiator: "machine",
  hostname: "temporal-worker-0",
  machineId: "talos-node-1",
  platform: "linux",
  harness: "temporal",
  model: "claude-sonnet-4-6",
  herdrCoreId: null,
  hcTerminal: null,
  hcAddress: null,
  herdrSpace: null,
  herdrSpaceName: null,
  herdrTab: null,
  herdrTabName: null,
  herdrPane: null,
  terminalState: null,
  status: "active",
});

const ROOT_AGENT = agentRecord({
  id: ROOT_ID,
  key: ROOT_KEY,
  name: "Parent Coordinator",
  parentKey: null,
  status: "active",
});

const STOPPED_CHILD = agentRecord({
  id: CHILD_ID,
  key: CHILD_KEY,
  name: "Stopped Child",
  parentKey: SAMPLE_AGENT.key,
  status: "ended",
  hostname: "karpathy",
});

const POPULATED_OWNERSHIP = {
  agent: SAMPLE_AGENT,
  root: ROOT_AGENT,
  rootLive: true,
  children: [STOPPED_CHILD],
  worktrees: [
    {
      id: WORKTREE_ID,
      agentId: AGENT_ID,
      agentKey: SAMPLE_AGENT.key,
      hostname: "macbook",
      machineId: "macbook-pro-m4",
      path: WORKTREE_PATH,
      repo: "monorepo",
      branch: "resource-graph",
      headSha: null,
      dirty: false,
      createdByAgent: true,
      isHerdrPool: false,
      status: "active",
      firstSeenAt: NOW_ISO,
      lastSeenAt: NOW_ISO,
      removedAt: null,
    },
  ],
  links: [
    ownershipLink({
      id: PR_ID,
      kind: "pr",
      refId: "shepherdjerred/monorepo#6401",
      title: "Ownership pull request",
      url: PR_URL,
    }),
    ownershipLink({
      id: "77777777-7777-4777-8777-777777777777",
      kind: "plan",
      refId: "plan-ownership",
      title: "Ownership plan",
      url: null,
    }),
    ownershipLink({
      id: "88888888-8888-4888-8888-888888888888",
      kind: "artifact",
      refId: "art-ownership",
      title: "Ownership artifact",
      url: null,
    }),
    ownershipLink({
      id: "99999999-9999-4999-8999-999999999999",
      kind: "session_archive",
      refId: "sess-ownership",
      title: "Ownership archive",
      url: null,
    }),
  ],
  usage: SAMPLE_USAGE,
  subtreeUsage: SUBTREE_USAGE,
} satisfies AgentOwnership;

const EMPTY_OWNERSHIP = {
  agent: { ...SAMPLE_AGENT, status: "stale" },
  root: {
    ...SAMPLE_AGENT,
    metadata: {},
    status: "stale",
    name: "Stale Root",
  },
  rootLive: false,
  children: [],
  worktrees: [],
  links: [],
  usage: SAMPLE_USAGE,
  subtreeUsage: SUBTREE_USAGE,
} satisfies AgentOwnership;

const ORPHAN_WORKTREE = {
  path: ORPHAN_WORKTREE_PATH,
  hostname: "karpathy",
  machineId: "karpathy",
  agentKey: ORPHAN_WORKTREE_AGENT,
  rootKey: ORPHAN_WORKTREE_AGENT,
  rootStatus: "ended",
} satisfies WorktreeOrphan;

function seedOrphansQueries(
  queryClient: QueryClient,
  options?: {
    readonly worktrees?: readonly WorktreeOrphan[];
    readonly openPrs?: readonly Record<string, unknown>[];
    readonly agents?: readonly AgentRecord[];
    readonly links?: readonly ReturnType<typeof makeTestPrLink>[];
  },
): void {
  queryClient.setQueryData(agentsOrphansQuery("worktree").queryKey, {
    kind: "worktree",
    items: [...(options?.worktrees ?? [])],
  });
  queryClient.setQueryData(hubGithubFacetQuery().queryKey, () =>
    GITHUB_FACET_SCHEMA.parse({
      key: "github",
      generatedAt: NOW_ISO,
      receivedAt: NOW_ISO,
      stale: false,
      data: {
        openPrs: [...(options?.openPrs ?? [])],
        merged7d: [],
        mergesByAuthor7d: {},
        rateLimits: { graphql: null, core: null },
      },
    }),
  );
  queryClient.setQueryData(hubMergeBatchesQuery().queryKey, () => ({
    items: [],
  }));
  queryClient.setQueryData(
    agentsListQuery({ limit: 200 }).queryKey,
    makeEmptyAgentList(options?.agents ?? []),
  );
  queryClient.setQueryData(agentsLinksByKindQuery("pr").queryKey, {
    items: [...(options?.links ?? [])],
  });
}

function seedEmptyOrphans(queryClient: QueryClient): void {
  seedOrphansQueries(queryClient);
}

function seedPopulatedOrphans(queryClient: QueryClient): void {
  const blockedAgent = agentRecord({
    id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    key: ORPHAN_PR_AGENT,
    name: "Blocked PR Owner",
    status: "blocked",
    herdrCoreId: "karpathy",
    herdrSpaceName: "checkout",
  });
  queryClient.setQueryData(
    agentsListQuery({ activeOnly: true, limit: 100 }).queryKey,
    makeEmptyAgentList(),
  );
  seedOrphansQueries(queryClient, {
    worktrees: [ORPHAN_WORKTREE],
    openPrs: [
      {
        number: 6402,
        title: "Orphan pull request",
        url: "https://github.com/shepherdjerred/monorepo/pull/6402",
        authorLogin: "shepherdjerred",
        authorKind: "human",
        draft: false,
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
        ageHours: 2,
        branch: "feat/orphan-pr",
        baseRefName: "main",
        checks: "PASSING",
        reviewDecision: null,
        exactHeadApproved: false,
        mergeable: "MERGEABLE",
        labels: [],
        isRenovate: false,
      },
      {
        number: 6403,
        title: "Blocked owner pull request",
        url: "https://github.com/shepherdjerred/monorepo/pull/6403",
        authorLogin: "shepherdjerred",
        authorKind: "human",
        draft: false,
        createdAt: NOW_ISO,
        updatedAt: NOW_ISO,
        ageHours: 1,
        branch: "feat/blocked-pr",
        baseRefName: "main",
        checks: "FAILING",
        reviewDecision: null,
        exactHeadApproved: false,
        mergeable: "CONFLICTING",
        labels: [],
        isRenovate: false,
      },
    ],
    agents: [blockedAgent],
    links: [
      makeTestPrLink({
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        pr: 6403,
        agent: blockedAgent,
        title: "Blocked owner pull request",
        now: NOW_ISO,
      }),
    ],
  });
}

function seedOwnership(
  queryClient: QueryClient,
  ownership: AgentOwnership,
): void {
  queryClient.setQueryData(
    agentByKeyQuery(SAMPLE_AGENT.key).queryKey,
    SAMPLE_PROFILE,
  );
  queryClient.setQueryData(
    agentOwnershipQuery(SAMPLE_AGENT.key).queryKey,
    ownership,
  );
}

const { mount: mountHub, cleanup } = createHubMountHarness();
afterEach(cleanup);

describe("Hub Agents client module", () => {
  it("declares nav entry, command palette actions, and global search over agents and links", async () => {
    expect(agentsClientModule.id).toBe("agents");
    expect(agentsClientModule.basePath).toBe("/agents");
    expect(agentsClientModule.nav.map((item) => item.label)).toEqual([
      "Agents",
    ]);
    expect(agentsClientModule.commands?.map((cmd) => cmd.id)).toEqual([
      "fleet",
      "archive",
    ]);

    const hits: DiscoverHit[] = [
      {
        kind: "active_agent",
        id: AGENT_ID,
        title: "Hub Registry Coordinator",
        subtitle: "claude-code · macbook",
        agentKey: SAMPLE_AGENT.key,
        ref: SAMPLE_AGENT.key,
        url: null,
        excerpt: "claude-opus-4-6",
        timestamp: NOW_ISO,
        score: 100,
      },
      {
        kind: "link",
        id: PR_ID,
        title: "feat(agents): hub integration",
        subtitle: "pr · shepherdjerred/monorepo#5201",
        agentKey: SAMPLE_AGENT.key,
        ref: "shepherdjerred/monorepo#5201",
        url: "https://github.com/shepherdjerred/monorepo/pull/5201",
        excerpt: "open",
        timestamp: NOW_ISO,
        score: 75,
      },
    ];
    const search = createAgentsPaletteSearch(() => Promise.resolve({ hits }));
    const controller = new AbortController();
    const results = await search("registry", controller.signal);

    expect(results).toEqual([
      {
        id: `active_agent-${AGENT_ID}`,
        group: "Agents",
        label: "Hub Registry Coordinator",
        detail: "claude-code · macbook",
        to: `/agents/${encodeURIComponent(SAMPLE_AGENT.key)}`,
      },
      {
        id: `link-${PR_ID}`,
        group: "Agent links & archive",
        label: "feat(agents): hub integration",
        detail: "pr · shepherdjerred/monorepo#5201",
        to: `/agents/${encodeURIComponent(SAMPLE_AGENT.key)}?tab=links`,
      },
    ]);
  });

  it("renders Fleet and Agent Detail views with Herdr metadata, LLM usage, and canonical trace links inside Hub", async () => {
    const listData: ListAgentsOutput = {
      items: [SAMPLE_AGENT],
      nextCursor: null,
      total: 1,
      countsByKey: {
        [SAMPLE_AGENT.key]: {
          issues: 0,
          incidents: 0,
          prs: 1,
          deliveries: 1,
          artifacts: 0,
          traces: 1,
          plans: 0,
        },
      },
      prioritiesByKey: { [SAMPLE_AGENT.key]: "p0" },
      topLinksByKey: {
        [SAMPLE_AGENT.key]: [
          {
            kind: "pr",
            role: "authored",
            refId: "shepherdjerred/monorepo#5201",
            title: "feat(agents): hub integration",
            url: "https://github.com/shepherdjerred/monorepo/pull/5201",
            status: "open",
          },
          {
            kind: "trace",
            role: "telemetry",
            refId: "trace-abc123def456",
            title: "Agent planning turn",
            url: null,
            status: null,
          },
        ],
      },
      usageByKey: { [SAMPLE_AGENT.key]: SAMPLE_USAGE },
    };
    const { container: fleetContainer } = await mountHub(
      "/agents",
      (queryClient) => {
        queryClient.setQueryData(
          agentsListQuery({ activeOnly: true, limit: 100 }).queryKey,
          listData,
        );
        queryClient.setQueryData(
          agentByKeyQuery(SAMPLE_AGENT.key).queryKey,
          SAMPLE_PROFILE,
        );
        seedEmptyOrphans(queryClient);
      },
    );
    await vi.waitFor(() => {
      expect(fleetContainer.textContent).toContain("Hub Consolidation Lead");
    }, 10_000);
    expect(fleetContainer.textContent).toContain("MacBook");
    expect(
      fleetContainer.querySelector(
        'select[aria-label="Filter by machine"] option[value="desktop"]',
      ),
    ).not.toBeNull();
    expect(fleetContainer.textContent).toContain("hc://macbook/t12");
    expect(fleetContainer.textContent).toContain("P0");
    expect(fleetContainer.textContent).toContain("Pinned");
    expect(fleetContainer.textContent).toContain("reviewing");
    expect(fleetContainer.textContent).toContain("#5201");
    expect(fleetContainer.textContent).toContain(
      "claude-opus-4-6 · 14 turns · 176.9K tok · $1.24",
    );

    const { container: overviewContainer } = await mountHub(
      `/agents/${encodeURIComponent(SAMPLE_AGENT.key)}?tab=overview`,
      (queryClient) => {
        queryClient.setQueryData(
          agentByKeyQuery(SAMPLE_AGENT.key).queryKey,
          SAMPLE_PROFILE,
        );
      },
    );
    await vi.waitFor(() => {
      expect(overviewContainer.textContent).toContain("LLM Usage");
    }, 10_000);
    expect(overviewContainer.textContent).toContain("Hub Consolidation Lead");
    expect(overviewContainer.textContent).toContain(
      "Consolidate Agents and LLM views",
    );
    expect(overviewContainer.textContent).toContain("reviewing");
    expect(overviewContainer.textContent).toContain("96,000");
    expect(overviewContainer.textContent).toContain("12,400");
    expect(overviewContainer.textContent).toContain("2,800");
    expect(overviewContainer.textContent).toContain("$1.24");
    const tracesLink = [...overviewContainer.querySelectorAll("a")].find(
      (link) => link.textContent === "LLM Traces",
    );
    expect(tracesLink?.getAttribute("href")).toBe("/llm/traces");
    const spendLink = [...overviewContainer.querySelectorAll("a")].find(
      (link) => link.textContent === "LLM Spend",
    );
    expect(spendLink?.getAttribute("href")).toBe("/llm/spend");

    const { container: detailContainer } = await mountHub(
      `/agents/${encodeURIComponent(SAMPLE_AGENT.key)}?tab=links`,
      (queryClient) => {
        queryClient.setQueryData(
          agentByKeyQuery(SAMPLE_AGENT.key).queryKey,
          SAMPLE_PROFILE,
        );
      },
    );
    await vi.waitFor(() => {
      expect(detailContainer.textContent).toContain(
        "PRs & Transitive Deliveries",
      );
    }, 10_000);
    expect(detailContainer.textContent).toContain(
      "via shepherdjerred/monorepo#5201",
    );
    expect(detailContainer.textContent).toContain("rel-hub-20261206");
    const traceLink = [...detailContainer.querySelectorAll("a")].find((link) =>
      link.textContent?.includes("Agent planning turn"),
    );
    expect(traceLink?.getAttribute("href")).toBe(
      "/llm/traces?traceId=trace-abc123def456",
    );
  });
});

function initiatorList(items: ListAgentsOutput["items"], total: number) {
  return {
    items,
    nextCursor: null,
    total,
    countsByKey: {},
    prioritiesByKey: {},
    topLinksByKey: {},
    usageByKey: {},
  } satisfies ListAgentsOutput;
}

/**
 * Totals exceed the returned page, and the filtered page carries a name that
 * the unfiltered page lacks, so only the server-side filter can satisfy it.
 */
function seedInitiatorFleet(queryClient: QueryClient): void {
  const base = { activeOnly: true } as const;
  const seed = (
    input: Parameters<typeof agentsListQuery>[0],
    data: ListAgentsOutput,
  ) => {
    queryClient.setQueryData(agentsListQuery(input).queryKey, data);
  };
  seed(
    { ...base, limit: 100 },
    initiatorList([SAMPLE_AGENT, MACHINE_AGENT], 150),
  );
  for (const [initiator, agent, total] of [
    ["human", SAMPLE_AGENT, 120],
    ["machine", { ...MACHINE_AGENT, name: "Machine Page Agent" }, 30],
  ] as const) {
    seed({ ...base, initiator, limit: 100 }, initiatorList([agent], total));
    seed({ ...base, initiator, limit: 1 }, initiatorList([agent], total));
  }
}

describe("Hub Agents initiator badge and filter", () => {
  it("renders a Machine badge only for machine-initiated agents and filters the fleet via All / Human / Machine tabs", async () => {
    const { container } = await mountHub("/agents", (queryClient) => {
      seedInitiatorFleet(queryClient);
      seedEmptyOrphans(queryClient);
    });

    await vi.waitFor(() => {
      expect(container.textContent).toContain("Hub Consolidation Lead");
      expect(container.textContent).toContain("Incident Commander Workflow");
    }, 10_000);

    const rows = [...container.querySelectorAll("li.hub-agents-row")];
    expect(rows).toHaveLength(2);
    const humanRow = rows.find((row) =>
      row.textContent?.includes("Hub Consolidation Lead"),
    );
    const machineRow = rows.find((row) =>
      row.textContent?.includes("Incident Commander Workflow"),
    );
    expect(humanRow).toBeDefined();
    expect(machineRow).toBeDefined();

    const humanRowMachineChip = [
      ...(humanRow?.querySelectorAll<HTMLElement>(".ui-chip") ?? []),
    ].find((chip) => chip.textContent === "Machine");
    expect(humanRowMachineChip).toBeUndefined();

    const machineRowMachineChip = [
      ...(machineRow?.querySelectorAll<HTMLElement>(".ui-chip") ?? []),
    ].find((chip) => chip.textContent === "Machine");
    expect(machineRowMachineChip).toBeDefined();
    expect(machineRowMachineChip?.dataset["sev"]).toBe("info");

    const initiatorGroup = container.querySelector(
      '[role="radiogroup"][aria-label="Filter by initiator"]',
    );
    expect(initiatorGroup).not.toBeNull();
    const initiatorTabs = [
      ...(initiatorGroup?.querySelectorAll<HTMLButtonElement>(
        '[role="radio"]',
      ) ?? []),
    ];
    expect(initiatorTabs.map((tab) => tab.textContent)).toEqual([
      "All150",
      "Human120",
      "Machine30",
    ]);
    expect(initiatorTabs[0]?.getAttribute("aria-checked")).toBe("true");

    initiatorTabs[2]?.click();
    await vi.waitFor(() => {
      expect(initiatorTabs[2]?.getAttribute("aria-checked")).toBe("true");
      expect(container.querySelectorAll("li.hub-agents-row")).toHaveLength(1);
    }, 10_000);
    expect(container.textContent).toContain("Machine Page Agent");
    expect(container.textContent).not.toContain("Hub Consolidation Lead");
    // Live counts stay accurate across all tabs while filtered.
    expect(initiatorTabs.map((tab) => tab.textContent)).toEqual([
      "All150",
      "Human120",
      "Machine30",
    ]);

    initiatorTabs[1]?.click();
    await vi.waitFor(() => {
      expect(initiatorTabs[1]?.getAttribute("aria-checked")).toBe("true");
      expect(container.querySelectorAll("li.hub-agents-row")).toHaveLength(1);
    }, 10_000);
    expect(container.textContent).toContain("Hub Consolidation Lead");
    expect(container.textContent).not.toContain("Machine Page Agent");

    initiatorTabs[0]?.click();
    await vi.waitFor(() => {
      expect(initiatorTabs[0]?.getAttribute("aria-checked")).toBe("true");
      expect(container.querySelectorAll("li.hub-agents-row")).toHaveLength(2);
    }, 10_000);
  });

  it("initializes the fleet initiator filter from the URL query parameter", async () => {
    const { container } = await mountHub(
      "/agents?initiator=machine",
      (queryClient) => {
        seedInitiatorFleet(queryClient);
        seedEmptyOrphans(queryClient);
      },
    );

    await vi.waitFor(() => {
      expect(container.textContent).toContain("Machine Page Agent");
    }, 10_000);
    expect(container.textContent).not.toContain("Hub Consolidation Lead");

    const initiatorGroup = container.querySelector(
      '[role="radiogroup"][aria-label="Filter by initiator"]',
    );
    const machineTab = [
      ...(initiatorGroup?.querySelectorAll('[role="radio"]') ?? []),
    ].find((tab) => tab.textContent?.startsWith("Machine"));
    expect(machineTab?.getAttribute("aria-checked")).toBe("true");
  });
});

describe("Hub Agents machine filter", () => {
  it("says how much of the fleet it checked when more agents exist", async () => {
    const { container } = await mountHub("/agents?machine=jobs", (client) => {
      seedInitiatorFleet(client);
      seedEmptyOrphans(client);
    });
    await vi.waitFor(() => {
      expect(container.textContent).toContain(
        "Only the 2 most recent of 150 agents were checked for Jobs, and none match.",
      );
    }, 10_000);
    expect(container.textContent).not.toContain(
      "No agents match the current filters.",
    );
  });
});

describe("Hub agent ownership neighborhood", () => {
  it("renders the ownership graph with a parent, a stopped child, a worktree, and a PR link", async () => {
    const { container } = await mountHub(
      `/agents/${encodeURIComponent(SAMPLE_AGENT.key)}?tab=graph`,
      (queryClient) => {
        seedOwnership(queryClient, POPULATED_OWNERSHIP);
      },
    );
    await vi.waitFor(() => {
      expect(container.textContent).toContain("Parent Coordinator");
      expect(container.textContent).toContain("Stopped Child");
    }, 10_000);

    const graphTab = [...container.querySelectorAll('[role="radio"]')].find(
      (tab) => tab.textContent?.includes("Graph"),
    );
    expect(graphTab?.getAttribute("aria-checked")).toBe("true");
    expect(container.textContent).toContain("Root session");
    expect(container.textContent).toContain("Subtree LLM usage");
    expect(container.textContent).toContain("274.7K");
    expect(container.textContent).toContain("$2.15");
    expect(container.textContent).toContain("Ended");
    expect(container.textContent).toContain(WORKTREE_PATH);
    expect(container.textContent).toContain("Ownership pull request");
    expect(container.textContent).not.toContain(
      "The root session is not live.",
    );
    expect(container.textContent).not.toContain(
      "No child agents, worktrees, or ownership links.",
    );

    const rootLink = [...container.querySelectorAll("a")].find((link) =>
      link.textContent?.includes("Parent Coordinator"),
    );
    expect(rootLink?.getAttribute("href")).toContain(
      encodeURIComponent(ROOT_KEY),
    );

    const childLink = [...container.querySelectorAll("a")].find((link) =>
      link.textContent?.includes("Stopped Child"),
    );
    expect(childLink?.getAttribute("href")).toContain(
      `/agents/${encodeURIComponent(CHILD_KEY)}`,
    );

    const worktreeLink = [...container.querySelectorAll("a")].find((link) =>
      link.textContent?.includes(WORKTREE_PATH),
    );
    expect(worktreeLink?.getAttribute("href")).toContain("tab=worktrees");
    expect(worktreeLink?.getAttribute("href")).toContain(
      encodeURIComponent(SAMPLE_AGENT.key),
    );

    const prLink = container.querySelector(`a[href="${PR_URL}"]`);
    expect(prLink?.textContent).toContain("Ownership pull request");

    const planLink = [...container.querySelectorAll("a")].find((link) =>
      link.textContent?.includes("Ownership plan"),
    );
    expect(planLink?.getAttribute("href")).toContain("tab=plans");

    const artifactLink = [...container.querySelectorAll("a")].find((link) =>
      link.textContent?.includes("Ownership artifact"),
    );
    expect(artifactLink?.getAttribute("href")).toContain("tab=links");

    const archiveLink = [...container.querySelectorAll("a")].find((link) =>
      link.textContent?.includes("Ownership archive"),
    );
    expect(archiveLink?.getAttribute("href")).toContain("tab=transcript");
  });

  it("renders an empty ownership neighborhood when the root session is not live", async () => {
    const { container } = await mountHub(
      `/agents/${encodeURIComponent(SAMPLE_AGENT.key)}?tab=graph`,
      (queryClient) => {
        seedOwnership(queryClient, EMPTY_OWNERSHIP);
      },
    );
    await vi.waitFor(() => {
      expect(container.textContent).toContain("The root session is not live.");
    }, 10_000);
    expect(container.textContent).toContain("Stale Root");
    expect(container.textContent).toContain(
      "No child agents, worktrees, or ownership links.",
    );
    expect(container.textContent).not.toContain("Direct children");
    expect(container.textContent).not.toContain("Stopped Child");
  });

  it("renders fleet orphan worktrees and GitHub-first PR ownership linked to their owners", async () => {
    const { container } = await mountHub("/agents", (queryClient) => {
      seedPopulatedOrphans(queryClient);
    });
    await vi.waitFor(() => {
      expect(container.textContent).toContain(ORPHAN_WORKTREE_PATH);
      expect(container.textContent).toContain("Orphan pull request");
      expect(container.textContent).toContain("Blocked owner pull request");
    }, 10_000);

    expect(container.textContent).toContain("Orphans");
    expect(container.textContent).toContain("Pull requests");

    const worktreeOwner = [...container.querySelectorAll("a")].find(
      (link) => link.textContent === ORPHAN_WORKTREE_AGENT,
    );
    expect(worktreeOwner?.getAttribute("href")).toContain(
      `/agents/${encodeURIComponent(ORPHAN_WORKTREE_AGENT)}`,
    );

    const prOwner = [...container.querySelectorAll("a")].find(
      (link) => link.textContent === ORPHAN_PR_AGENT,
    );
    expect(prOwner?.getAttribute("href")).toContain(
      `/agents/${encodeURIComponent(ORPHAN_PR_AGENT)}`,
    );
  });
});

const SAMPLE_DISPATCH_STATUS: DispatchStatusResponse = {
  enabled: true,
  autoIntakeEnabled: true,
  providers: [],
  workers: [
    {
      id: "karpathy",
      label: "Karpathy",
      platform: "darwin",
      online: true,
      cpuUtilPct: 44.2,
      cpuCores: 16,
      memoryUsedPct: 61.8,
      freeMemoryMb: 20_000,
      onBattery: false,
      activeAgents: 2,
      activeMachineAgents: 1,
      projectedCpuPct: 60,
      activeLocks: ["test-postgres", "docker"],
      saturated: false,
      lastDispatchedAt: NOW_ISO,
    },
    {
      id: "macbook",
      label: "MacBook",
      platform: "darwin",
      online: true,
      cpuUtilPct: 18,
      cpuCores: 12,
      memoryUsedPct: 49,
      freeMemoryMb: 18_000,
      onBattery: false,
      activeAgents: 1,
      activeMachineAgents: 0,
      projectedCpuPct: 25,
      activeLocks: [],
      saturated: false,
      lastDispatchedAt: null,
    },
    {
      id: "windows",
      label: "Windows",
      platform: "win32",
      online: false,
      cpuUtilPct: null,
      cpuCores: null,
      memoryUsedPct: null,
      freeMemoryMb: null,
      onBattery: null,
      activeAgents: 0,
      activeMachineAgents: 0,
      projectedCpuPct: null,
      activeLocks: [],
      saturated: false,
      lastDispatchedAt: null,
    },
  ],
  activeAssignments: [
    {
      id: "asgn-1",
      issueIdentifier: "AI-701",
      issueTitle: "Ship Phase 3 CLI",
      status: "running",
      requestedProvider: "claude-code",
      provider: "claude-code",
      requestedWorker: "karpathy",
      workerMachine: "karpathy",
      runtimeKind: "herdr",
      sessionRef: null,
      workspaceRef: null,
      branch: "feat/phase-3",
      prNumber: 801,
      prUrl: null,
      resourceLocks: ["test-postgres"],
      questionSummary: null,
      lastError: null,
      requestedBy: "jerred",
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      dispatchedAt: NOW_ISO,
      completedAt: null,
    },
    {
      id: "asgn-2",
      issueIdentifier: "AI-702",
      issueTitle: "Review dispatch strip",
      status: "needs_human",
      requestedProvider: "codex",
      provider: "codex",
      requestedWorker: "macbook",
      workerMachine: "macbook",
      runtimeKind: "herdr",
      sessionRef: null,
      workspaceRef: null,
      branch: null,
      prNumber: null,
      prUrl: null,
      resourceLocks: [],
      questionSummary: "Confirm lock policy",
      lastError: null,
      requestedBy: "jerred",
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      dispatchedAt: NOW_ISO,
      completedAt: null,
    },
    {
      id: "asgn-3",
      issueIdentifier: "AI-703",
      issueTitle: "PR ready task",
      status: "pr_ready",
      requestedProvider: "auto",
      provider: "antigravity",
      requestedWorker: null,
      workerMachine: "karpathy",
      runtimeKind: "herdr",
      sessionRef: null,
      workspaceRef: null,
      branch: "feat/ready",
      prNumber: 803,
      prUrl: null,
      resourceLocks: [],
      questionSummary: null,
      lastError: null,
      requestedBy: "jerred",
      createdAt: NOW_ISO,
      updatedAt: NOW_ISO,
      dispatchedAt: NOW_ISO,
      completedAt: null,
    },
  ],
  recentAssignments: [],
};

function seedFleetWithDispatch(
  queryClient: QueryClient,
  dispatchStatus: DispatchStatusResponse,
): void {
  queryClient.setQueryData(
    agentsListQuery({ activeOnly: true, limit: 100 }).queryKey,
    {
      items: [SAMPLE_AGENT],
      nextCursor: null,
      total: 1,
      countsByKey: {},
      prioritiesByKey: {},
      topLinksByKey: {},
      usageByKey: {},
    },
  );
  queryClient.setQueryData(dispatchStatusQuery().queryKey, dispatchStatus);
  seedEmptyOrphans(queryClient);
}

describe("Hub Agents Workers & Queue strip", () => {
  it("renders workers with CPU/RAM/locks and active assignments linked to Tracker", async () => {
    const { container } = await mountHub("/agents", (queryClient) => {
      seedFleetWithDispatch(queryClient, SAMPLE_DISPATCH_STATUS);
    });

    await vi.waitFor(() => {
      expect(container.textContent).toContain("Karpathy");
      expect(container.textContent).toContain("AI-701");
    }, 10_000);

    const strip = container.querySelector('[aria-label="Workers & Queue"]');
    expect(strip).not.toBeNull();
    expect(strip?.textContent).toContain("Karpathy");
    expect(strip?.textContent).toContain("44%");
    expect(strip?.textContent).toContain("62%");
    expect(strip?.textContent).toContain("test-postgres");
    expect(strip?.textContent).toContain("docker");
    expect(strip?.textContent).toContain("MacBook");
    expect(strip?.textContent).toContain("Windows");
    expect(strip?.textContent).toContain("Offline");
    expect(strip?.textContent).toContain("AI-701");
    expect(strip?.textContent).toContain("Running");
    expect(strip?.textContent).toContain("claude-code");
    expect(strip?.textContent).toContain("AI-702");
    expect(strip?.textContent).toContain("Needs human");
    expect(strip?.textContent).toContain("AI-703");
    expect(strip?.textContent).toContain("PR ready");

    const issueLink = strip?.querySelector(
      'a[href="https://tracker.tailnet-1a49.ts.net/issues/AI-701"]',
    );
    expect(issueLink?.textContent).toBe("AI-701");
  });

  it("quietly omits the Workers & Queue strip when empty", async () => {
    const { container } = await mountHub("/agents", (queryClient) => {
      seedFleetWithDispatch(queryClient, {
        enabled: false,
        autoIntakeEnabled: false,
        providers: [],
        workers: [],
        activeAssignments: [],
        recentAssignments: [],
      });
    });

    await vi.waitFor(() => {
      expect(container.textContent).toContain("Hub Consolidation Lead");
    }, 10_000);
    expect(
      container.querySelector('[aria-label="Workers & Queue"]'),
    ).toBeNull();
  });
});

describe("Hub Agents polish: CLI commands, keyboard navigation, and refresh", () => {
  it("builds accurate toolkit agent ls commands and counts active filters", () => {
    expect(buildFleetLsCommand({})).toBe("toolkit agent ls --active --json");
    expect(buildFleetLsCommand({ scope: "all", machine: "karpathy" })).toBe(
      "toolkit agent ls --machine karpathy --json",
    );
    expect(
      buildFleetLsCommand({
        status: "blocked",
        harness: "codex",
      }),
    ).toBe("toolkit agent ls --harness codex --json");
    expect(countActiveFilters({})).toBe(0);
    expect(countActiveFilters({ machine: "macbook", q: "hub" })).toBe(2);
  });

  it("focuses search on / and navigates fleet rows with j/k without colliding with ?", async () => {
    const { container } = await mountHub("/agents", (queryClient) => {
      seedInitiatorFleet(queryClient);
      seedEmptyOrphans(queryClient);
    });

    await vi.waitFor(() => {
      expect(container.querySelectorAll("li.hub-agents-row")).toHaveLength(2);
    }, 10_000);

    expect(
      container.querySelector('button[aria-label="Refresh agent fleet"]'),
    ).not.toBeNull();
    expect(container.textContent).toContain("Copy CLI");

    const searchInput = container.querySelector<HTMLInputElement>(
      'input[type="search"]',
    );
    expect(searchInput?.placeholder).toContain("(/)");

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "/", bubbles: true }),
    );
    expect(document.activeElement).toBe(searchInput);

    searchInput?.blur();
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "j", bubbles: true }),
    );
    await vi.waitFor(() => {
      expect(
        container.querySelector('li.hub-agents-row[data-current="true"]'),
      ).not.toBeNull();
    });
    const firstCurrent = container.querySelector<HTMLLIElement>(
      'li.hub-agents-row[data-current="true"]',
    )?.dataset["agentKey"];
    expect(firstCurrent).toBe(SAMPLE_AGENT.key);

    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "j", bubbles: true }),
    );
    await vi.waitFor(() => {
      const secondCurrent = container.querySelector<HTMLLIElement>(
        'li.hub-agents-row[data-current="true"]',
      )?.dataset["agentKey"];
      expect(secondCurrent).toBe(MACHINE_AGENT.key);
    });
  });

  it("renders Refresh, Copy key, and Copy CLI in Agent Detail header", async () => {
    const { container } = await mountHub(
      `/agents/${encodeURIComponent(SAMPLE_AGENT.key)}?tab=overview`,
      (queryClient) => {
        queryClient.setQueryData(
          agentByKeyQuery(SAMPLE_AGENT.key).queryKey,
          SAMPLE_PROFILE,
        );
      },
    );

    await vi.waitFor(() => {
      expect(container.textContent).toContain("Hub Consolidation Lead");
    }, 10_000);
    expect(
      container.querySelector('button[aria-label="Refresh agent profile"]'),
    ).not.toBeNull();
    expect(container.textContent).toContain("Copy key");
    expect(container.textContent).toContain("Copy CLI");
  });
});
