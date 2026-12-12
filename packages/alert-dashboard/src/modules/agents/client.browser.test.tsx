import type {
  AgentProfile,
  AgentRecord,
  DiscoverHit,
  ListAgentsOutput,
} from "@shepherdjerred/agents/contract";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createHubMountHarness,
  installHubJsdomGlobals,
} from "#client/test-mount.tsx";

import { agentByKeyQuery, agentsListQuery } from "./api.ts";
import { agentsClientModule, createAgentsPaletteSearch } from "./client.tsx";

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
  metadata: { branch: "central-agent-registry" },
  createdAt: NOW_ISO,
  updatedAt: NOW_ISO,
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
  ],
  linksByKind: {},
  plans: [],
  children: [],
  snapshots: [],
  priority: null,
} satisfies AgentProfile;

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

  it("renders Fleet and Agent Detail views with nested PR -> Delivery links inside Hub", async () => {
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
          traces: 0,
          plans: 0,
        },
      },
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
      },
    );
    await vi.waitFor(() => {
      expect(fleetContainer.textContent).toContain("Hub Registry Coordinator");
    }, 10_000);
    expect(fleetContainer.textContent).toContain("MacBook");
    expect(fleetContainer.textContent).toContain("hc://macbook/t12");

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
  });
});
