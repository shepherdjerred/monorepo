import path from "node:path";
import { pathToFileURL } from "node:url";
import { expect, test } from "vitest";
import { z } from "zod";

const HERDR_APP_ROOT = path.resolve(
  import.meta.dirname,
  "../../private_dot_config/herdr-app",
);

async function loadModHelper(
  relPath: string,
): Promise<Record<string, unknown>> {
  const target = path.join(HERDR_APP_ROOT, "mods", relPath);
  const mod: unknown = await import(pathToFileURL(target).href);
  return z.record(z.string(), z.unknown()).parse(mod);
}

function callExport(
  mod: Record<string, unknown>,
  name: string,
  ...args: unknown[]
): unknown {
  const fn = mod[name];
  if (typeof fn !== "function") {
    throw new TypeError(`Expected function export ${name}`);
  }
  return Reflect.apply(fn, undefined, args);
}

const SAMPLE_FLEET_PAYLOAD = {
  items: [
    {
      key: "antigravity:root-1",
      name: "Graph Builder",
      harness: "antigravity",
      model: "Gemini Neon (High)",
      effort: "high",
      status: "active",
      parentKey: null,
      hcAddress: "karpathy/t5d",
      hcTerminal: "t5d",
      hostname: "karpathy",
      lastHeartbeatAt: "2026-12-21T06:00:00Z",
    },
    {
      key: "antigravity:child-1",
      name: "Subagent",
      harness: "antigravity",
      model: "Gemini Carbon (Medium)",
      status: "active",
      parentKey: "antigravity:root-1",
      hcAddress: "karpathy/t5d",
      hcTerminal: "t5d",
      lastHeartbeatAt: "2026-12-21T06:01:00Z",
    },
    {
      key: "muse:local-2",
      name: "Muse Runner",
      harness: "muse",
      model: "astra",
      status: "blocked",
      parentKey: null,
      hcAddress: "t9a",
      hcTerminal: "t9a",
      lastHeartbeatAt: "2026-12-21T05:59:00Z",
    },
  ],
  countsByKey: {
    "antigravity:root-1": {
      issues: 1,
      incidents: 1,
      prs: 1,
      deliveries: 0,
      artifacts: 0,
      traces: 3,
      plans: 1,
    },
  },
  topLinksByKey: {
    "antigravity:root-1": [
      {
        kind: "tracker_issue",
        role: "implements",
        refId: "AI-1234",
        title: "Connected graph",
        url: "https://hub.tailnet-1a49.ts.net/tracker/AI-1234",
        status: "in_progress",
      },
      {
        kind: "incident",
        role: "investigates",
        refId: "INC-169",
        title: "CI queue stalled",
        url: "https://hub.tailnet-1a49.ts.net/incidents/INC-169",
        status: "open",
      },
    ],
    "muse:local-2": [
      {
        kind: "pr",
        role: "owns",
        refId: "shepherdjerred/monorepo#6590",
        title: "PR title",
        url: "https://github.com/shepherdjerred/monorepo/pull/6590",
        status: "open",
      },
    ],
  },
  prioritiesByKey: { "antigravity:root-1": "p1" },
  usageByKey: {
    "antigravity:root-1": {
      turns: 9,
      inputTokens: 45_000,
      cachedInputTokens: 20_000,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 3200,
      reasoningTokens: 1100,
      totalTokens: 69_300,
      costUsd: 0.42,
      lastSeenAt: "2026-12-21T06:00:00Z",
      billingMode: "subscription_quota",
      providers: ["google"],
      models: ["Gemini Neon (High)"],
    },
    "muse:local-2": {
      turns: 12,
      inputTokens: 10_000,
      cachedInputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 2000,
      reasoningTokens: 0,
      totalTokens: 12_000,
      costUsd: 0,
      lastSeenAt: null,
      billingMode: null,
      providers: ["meta"],
      models: ["astra"],
    },
  },
};

test("fleet-graph builds shared graph, resolves byTerminal, work chips, usage hints, and falls back gracefully", async () => {
  const mod = await loadModHelper("my-agents/fleet-graph.js");
  const graph = z
    .object({
      liveCount: z.number(),
      subagentCount: z.number(),
      updatedAt: z.number(),
      byTerminal: z.record(z.string(), z.unknown()),
    })
    .parse(
      callExport(
        mod,
        "buildFleetGraph",
        SAMPLE_FLEET_PAYLOAD,
        1_700_000_000_000,
      ),
    );

  expect(graph.liveCount).toBe(3);
  expect(graph.subagentCount).toBe(1);
  expect(graph.updatedAt).toBe(1_700_000_000_000);

  const entry1 = callExport(mod, "lookupFleetEntry", graph, "karpathy/t5d");
  expect(entry1).toMatchObject({
    key: "antigravity:root-1",
    priority: "p1",
    usage: { latestModel: "Gemini Neon (High)", turnCount: 9, costUsd: 0.42 },
  });
  expect(callExport(mod, "primaryWorkChip", entry1)).toMatchObject({
    kind: "incident",
    label: "INC-169",
  });
  expect(callExport(mod, "usageHint", entry1)).toBe("Neon · $0.42");

  const entry2 = callExport(mod, "lookupFleetEntry", graph, "t9a");
  expect(callExport(mod, "primaryWorkChip", entry2)).toMatchObject({
    kind: "pr",
    label: "#6590",
  });
  expect(callExport(mod, "usageHint", entry2)).toBe("Astra · 12t");

  const legacyGraph = z
    .object({
      countsByKey: z.record(z.string(), z.unknown()),
      topLinksByKey: z.record(z.string(), z.unknown()),
      prioritiesByKey: z.record(z.string(), z.unknown()),
      usageByKey: z.record(z.string(), z.unknown()),
      liveCount: z.number(),
    })
    .parse(
      callExport(
        mod,
        "buildFleetGraph",
        { items: SAMPLE_FLEET_PAYLOAD.items.slice(0, 1) },
        42,
      ),
    );
  expect(legacyGraph.countsByKey).toEqual({});
  expect(legacyGraph.topLinksByKey).toEqual({});
  expect(legacyGraph.prioritiesByKey).toEqual({});
  expect(legacyGraph.usageByKey).toEqual({});
  expect(legacyGraph.liveCount).toBe(1);

  const machinesMod = await loadModHelper("my-agents/machines.js");
  expect(
    callExport(
      machinesMod,
      "parseLocalCoreId",
      JSON.stringify({ core: { id: "core-mac-1" } }),
    ),
  ).toBe("core-mac-1");
  expect(
    callExport(
      mod,
      "mergeServerPriorities",
      {
        priorities: [
          {
            coreId: "core-mac-1",
            terminalId: "t1",
            priority: "p0",
            ended: false,
          },
          {
            coreId: "core-karpathy",
            terminalId: "t5d",
            priority: "p2",
            ended: false,
          },
          {
            coreId: "core-mac-1",
            terminalId: "t9",
            priority: "p1",
            ended: true,
          },
        ],
      },
      { "unknown-host/t3": "p3", t1: "p4" },
      {
        localCore: "core-mac-1",
        coreIds: { karpathy: "core-karpathy" },
        validLevels: new Set(["p0", "p1", "p2", "p3", "p4", "later"]),
      },
    ),
  ).toEqual({
    "unknown-host/t3": "p3",
    t1: "p0",
    "karpathy/t5d": "p2",
  });

  const store = new Map<string, unknown>([
    ["brim.quotas", [{ provider: "codex" }]],
  ]);
  const read = (k: string) => store.get(k);
  expect(
    callExport(
      mod,
      "readGatewayShared",
      read,
      "gateway.quotas",
      "brim.quotas",
      [],
    ),
  ).toEqual([{ provider: "codex" }]);
  store.set("gateway.quotas", [{ provider: "claude-code" }]);
  expect(
    callExport(
      mod,
      "readGatewayShared",
      read,
      "gateway.quotas",
      "brim.quotas",
      [],
    ),
  ).toEqual([{ provider: "claude-code" }]);
});

test("my-graph/graph.js formats metrics, Hub URLs, open commands, and panel visibility", async () => {
  const mod = await loadModHelper("my-graph/graph.js");
  expect(callExport(mod, "hubAgentUrl", "claude-code:sess/1")).toBe(
    "https://hub.tailnet-1a49.ts.net/agents/claude-code%3Asess%2F1",
  );
  expect(callExport(mod, "hubTracesUrl")).toBe(
    "https://hub.tailnet-1a49.ts.net/llm/traces",
  );
  expect(
    callExport(
      mod,
      "externalOpenCommand",
      "https://hub.tailnet-1a49.ts.net",
      "macos",
    ),
  ).toEqual({ command: "open", args: ["https://hub.tailnet-1a49.ts.net"] });
  expect(
    callExport(
      mod,
      "externalOpenCommand",
      "https://hub.tailnet-1a49.ts.net",
      "windows",
    ),
  ).toEqual({
    command: "cmd",
    args: ["/c", "start", "", "https://hub.tailnet-1a49.ts.net"],
  });
  expect(callExport(mod, "formatTokens", 1_450_000)).toBe("1.4M");
  expect(callExport(mod, "formatTokens", 12_400)).toBe("12k");
  expect(callExport(mod, "formatTokens", 1450)).toBe("1.4k");
  expect(callExport(mod, "formatUsd", 0.004)).toBe("<$0.01");
  expect(callExport(mod, "formatUsd", 1.25)).toBe("$1.25");
  expect(callExport(mod, "formatContextBar", 92)).toMatchObject({
    percent: 92,
    tone: "blocked",
  });
  expect(callExport(mod, "formatContextBar", 75)).toMatchObject({
    percent: 75,
    tone: "working",
  });
  expect(callExport(mod, "formatContextBar", 40)).toMatchObject({
    percent: 40,
    tone: "done",
  });

  const mine: unknown = await Bun.file(
    path.join(HERDR_APP_ROOT, "layouts/mine.json"),
  ).json();
  expect(callExport(mod, "graphPanelShown", mine)).toBe(false);
  expect(
    callExport(mod, "graphPanelShown", {
      id: "panel",
      hidden: false,
      children: [
        {
          id: "panel-body",
          type: "stack",
          active: "graph",
          children: [{ id: "graph", content: { mod: "my-graph" } }],
        },
      ],
    }),
  ).toBe(true);
});

test("my-graph/graph.js parses inspect payloads, groups transitive deliveries, and builds fleet preview", async () => {
  const mod = await loadModHelper("my-graph/graph.js");
  const inspectPayload = {
    target: "karpathy/t5d",
    matchedVia: "hcAddress",
    local: true,
    agent: {
      key: "claude-code:root",
      name: "Connected Graph",
      status: "active",
      harness: "claude-code",
      harnessVersion: "2.1.0",
      model: "claude-opus-4-6",
      effort: "high",
      hostname: "karpathy",
      machineId: "karpathy",
      parentKey: null,
      hcAddress: "karpathy/t5d",
    },
    profile: {
      worktrees: [
        {
          path: "/Users/jerred/.herdr/worktrees/monorepo/graph",
          branch: "herdr-connected-graph-mods",
          repo: "monorepo",
          dirty: true,
          status: "active",
        },
      ],
      children: [
        {
          key: "claude-code:sub1",
          name: "Explore",
          status: "active",
          model: "claude-haiku-4-5",
          hcAddress: "karpathy/t5d-sub",
        },
      ],
      links: [
        {
          id: "pr-link-1",
          kind: "pr",
          role: "owns",
          refId: "shepherdjerred/monorepo#6642",
          title: "Herdr connected graph",
          url: "https://github.com/shepherdjerred/monorepo/pull/6642",
          status: "open",
        },
        {
          id: "del-link-1",
          kind: "delivery",
          role: "triggers",
          refId: "rel-99",
          viaLinkId: "pr-link-1",
          status: "deployed",
          url: "https://hub.tailnet-1a49.ts.net/delivery/rel-99",
        },
        {
          id: "inc-link-1",
          kind: "incident",
          role: "fixes",
          refId: "INC-210",
          title: "Main CI red",
          url: "https://hub.tailnet-1a49.ts.net/incidents/INC-210",
          status: "mitigated",
        },
        {
          id: "fm-link-1",
          kind: "forum_post",
          role: "updates",
          refId: "FM-1017",
          title: "Coordination",
          url: "https://hub.tailnet-1a49.ts.net/forum/FM-1017",
          status: "open",
        },
      ],
      plans: [
        {
          id: "plan-1",
          title: "Connected Graph v3",
          artifactId: "art-plan-1",
          artifactUrl: "https://hub.tailnet-1a49.ts.net/artifacts/art-plan-1",
          sourcePath: "/tmp/plan.md",
        },
      ],
      usage: {
        turns: 18,
        inputTokens: 90_000,
        cachedInputTokens: 50_000,
        cacheReadTokens: 10_000,
        outputTokens: 6500,
        reasoningTokens: 2000,
        totalTokens: 158_500,
        costUsd: 2.35,
      },
    },
    ownership: { children: [], links: [] },
    live: {
      terminalId: "t5d",
      contextUsedPercent: 64,
      model: "claude-opus-4-6",
      modelSource: "live",
      effort: "high",
      costUsd: 2.35,
    },
  };

  const parsed = z
    .object({
      key: z.string(),
      hubUrl: z.string(),
      runtime: z.object({
        branch: z.string(),
        dirty: z.boolean(),
        model: z.string(),
      }),
      children: z.array(z.object({ key: z.string(), hubUrl: z.string() })),
      usage: z.object({
        turns: z.number(),
        cachedTokens: z.number(),
        costLabel: z.string(),
        contextBar: z.object({ percent: z.number(), tone: z.string() }),
      }),
      linkGroups: z.array(
        z.object({
          id: z.string(),
          items: z.array(
            z.object({
              refId: z.string(),
              deliveries: z.array(z.object({ status: z.string().nullable() })),
            }),
          ),
        }),
      ),
    })
    .parse(
      callExport(mod, "parseAgentInspect", JSON.stringify(inspectPayload)),
    );

  expect(parsed.key).toBe("claude-code:root");
  expect(parsed.runtime).toEqual({
    branch: "herdr-connected-graph-mods",
    dirty: true,
    model: "claude-opus-4-6",
  });
  expect(parsed.children[0]?.key).toBe("claude-code:sub1");
  expect(parsed.usage).toMatchObject({
    turns: 18,
    cachedTokens: 60_000,
    costLabel: "$2.35",
    contextBar: { percent: 64, tone: "done" },
  });
  expect(parsed.linkGroups.map((g) => g.id)).toEqual([
    "incidents",
    "prs",
    "forum",
    "plans",
  ]);
  const prGroup = parsed.linkGroups.find((g) => g.id === "prs");
  expect(prGroup?.items[0]?.deliveries).toEqual([{ status: "deployed" }]);

  expect(
    callExport(
      mod,
      "previewFromFleetGraph",
      {
        key: "codex:preview",
        name: "Codex",
        status: "active",
        harness: "codex",
        model: "gpt-5.4",
        topLinks: [
          {
            kind: "tracker_issue",
            refId: "AI-42",
            url: "https://hub.tailnet-1a49.ts.net/tracker/AI-42",
          },
        ],
      },
      { address: "t1", branch: "main", cwd: "/repo" },
      null,
    ),
  ).toMatchObject({
    source: "preview",
    key: "codex:preview",
    runtime: { branch: "main", worktreePath: "/repo" },
  });
});

test("my-menu/graph-actions builds Hub, Graph panel, and top linked ref items", async () => {
  const mod = await loadModHelper("my-menu/graph-actions.js");
  const fleetGraph = {
    byTerminal: {
      "karpathy/t5d": {
        key: "antigravity:root-1",
        topLinks: [
          {
            kind: "incident",
            refId: "INC-169",
            url: "https://hub.tailnet-1a49.ts.net/incidents/INC-169",
          },
          {
            kind: "pr",
            refId: "shepherdjerred/monorepo#6590",
            url: "https://github.com/shepherdjerred/monorepo/pull/6590",
          },
        ],
      },
    },
  };
  expect(
    callExport(
      mod,
      "graphMenuItems",
      { address: "karpathy/t5d", pane: "p1" },
      fleetGraph,
      "macbook",
    ),
  ).toEqual([
    [
      "Open in Hub",
      "open.url",
      { url: "https://hub.tailnet-1a49.ts.net/agents/antigravity%3Aroot-1" },
    ],
    [
      "Open Graph panel",
      "open.graph",
      { pane: "p1", terminal: "karpathy/t5d" },
    ],
    [
      "Open INC-169",
      "open.url",
      { url: "https://hub.tailnet-1a49.ts.net/incidents/INC-169" },
    ],
  ]);
});

test("fleet-graph isolates colliding bare terminal IDs across hosts and maps Herdr machine aliases", async () => {
  const mod = await loadModHelper("my-agents/fleet-graph.js");
  const payload = {
    items: [
      {
        key: "antigravity:macbook-t16w",
        name: "MacBook Agent",
        harness: "antigravity",
        status: "active",
        parentKey: null,
        herdrCoreId: "macbook",
        hostname: "macbook",
        machineId: "macbook",
        hcTerminal: "t16w",
        hcAddress: "t16w",
        lastHeartbeatAt: "2026-12-22T06:00:00Z",
      },
      {
        key: "antigravity:jerred-desktop-t16w",
        name: "Desktop Agent",
        harness: "antigravity",
        status: "active",
        parentKey: null,
        herdrCoreId: "jerred-desktop",
        hostname: "Jerred-Desktop",
        machineId: "jerred-desktop",
        hcTerminal: "t16w",
        hcAddress: "t16w",
        lastHeartbeatAt: "2026-12-22T06:05:00Z",
      },
      {
        key: "claude-code:karpathy-t16w",
        name: "Karpathy Agent",
        harness: "claude-code",
        status: "active",
        parentKey: null,
        herdrCoreId: "karpathy",
        hostname: "karpathy",
        machineId: "karpathy",
        hcTerminal: "t16w",
        hcAddress: "t16w",
        lastHeartbeatAt: "2026-12-22T06:03:00Z",
      },
    ],
  };
  const machineHosts = {
    desktop: ["desktop", "jerred-desktop"],
    karpathy: ["karpathy", "mac-mini"],
  };
  const graph = callExport(
    mod,
    "buildFleetGraph",
    payload,
    1_700_000_000_000,
    machineHosts,
  );

  // Even though jerred-desktop has the newest heartbeat for bare "t16w",
  // local MacBook lookup must resolve macbook-t16w, not jerred-desktop-t16w.
  expect(
    callExport(mod, "lookupFleetEntry", graph, "t16w", "macbook", machineHosts),
  ).toMatchObject({ key: "antigravity:macbook-t16w" });
  expect(
    callExport(
      mod,
      "lookupFleetEntry",
      graph,
      "desktop/t16w",
      "macbook",
      machineHosts,
    ),
  ).toMatchObject({ key: "antigravity:jerred-desktop-t16w" });
  expect(
    callExport(
      mod,
      "lookupFleetEntry",
      graph,
      "karpathy/t16w",
      "macbook",
      machineHosts,
    ),
  ).toMatchObject({ key: "claude-code:karpathy-t16w" });
  // Unknown remote machine must never silently fall back to another host's bare t16w.
  expect(
    callExport(
      mod,
      "lookupFleetEntry",
      graph,
      "jobs/t16w",
      "macbook",
      machineHosts,
    ),
  ).toBeNull();
});
