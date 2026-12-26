import { expect, test } from "vitest";
import {
  buildKidsByParent,
  buildLabeler,
  buildPriorityLookup,
} from "../../private_dot_config/herdr-app/mods/my-agents/machines.js";
import mine from "../../private_dot_config/herdr-app/layouts/mine.json";
import {
  accountUsage,
  mergeFleetUsage,
  parseUsageBatch,
  usageAgentName,
  usageFingerprint,
  usagePanelShown,
  usagePresentation,
  usageRows,
  usageTargetsByMachine,
} from "../../private_dot_config/herdr-app/mods/my-usage/usage.js";

const now = Date.UTC(2026, 11, 1);
const reset = Date.UTC(2026, 11, 2);
const weekly = {
  id: "weekly",
  label: "Weekly",
  usedPercent: 55,
  resetsAt: reset,
};

test("batches machine-local IDs and keeps identically named terminals distinct", () => {
  const batches = usageTargetsByMachine(
    new Map([
      ["t3", ""],
      ["mac/t3", ""],
      ["mac/t4", ""],
    ]),
  );
  expect(batches.get(null)).toEqual([{ address: "t3", id: "t3" }]);
  expect(batches.get("mac")).toEqual([
    { address: "mac/t3", id: "t3" },
    { address: "mac/t4", id: "t4" },
  ]);
  const reply = JSON.stringify({
    terminals: {
      t3: { provider: "codex", model: "gpt-test" },
      t4: { provider: "claude-code", model: "claude-test" },
      t9: { provider: "grok" },
    },
  });
  const usage = parseUsageBatch(reply, batches.get("mac"), now);
  expect([...usage.keys()]).toEqual(["mac/t3", "mac/t4"]);
  expect(usage.get("mac/t3")?.model).toBe("gpt-test");
  expect(usage.get("mac/t4")?.model).toBe("claude-test");
});

test("cached telemetry is invalidated when an address starts a different launch", () => {
  const terminal = {
    created_ms: 1,
    pid: 10,
    labels: { "sj.usage.launch": "old" },
  };
  expect(usageFingerprint(terminal)).not.toBe(
    usageFingerprint({
      ...terminal,
      labels: { "sj.usage.launch": "new" },
    }),
  );
});

test("Usage is a closed-by-default sibling of Files and Changes", () => {
  const body = mine.children
    .find(({ id }) => id === "work")
    .children.find(({ id }) => id === "work-body");
  const panel = body.children.find(({ id }) => id === "panel");
  const [stack] = panel.children;
  expect(panel.hidden).toBe(true);
  expect(stack.children.map(({ id }) => id)).toEqual([
    "files",
    "changes",
    "usage",
    "graph",
  ]);
  expect(usagePanelShown(mine)).toBe(false);

  const renderPanel = (active, hidden = false) => ({
    ...panel,
    hidden,
    children: [{ ...stack, active }],
  });
  expect(usagePanelShown(renderPanel("usage"))).toBe(true);
  expect(usagePanelShown(renderPanel("files"))).toBe(false);
  expect(usagePanelShown(renderPanel("changes"))).toBe(false);
  expect(usagePanelShown(renderPanel("usage", true))).toBe(false);
});

test("Usage shows each agent once, including detached helpers and quiet agents found by Toolkit", () => {
  const root = { address: "t1", program: { key: "codex", agent: true } };
  const helper = {
    address: "mac/t1",
    parent: "t1",
    report: { app: "claude-code" },
  };
  const quiet = {
    address: "t2",
    labels: { "sj.usage.launch": "quiet-launch" },
  };
  const shell = { address: "t3", program: { key: "fish" } };
  const live = new Map(
    [root, helper, quiet, shell].map((terminal) => [
      terminal.address,
      terminal,
    ]),
  );
  const reports = new Map([["t1", { address: "t1", space_name: "Work" }]]);
  const usage = { provider: "muse" };
  const cache = new Map([
    ["t2", { usage, fingerprint: usageFingerprint(quiet) }],
  ]);
  expect(
    usageRows(live, reports, cache).map(({ terminal }) => terminal.address),
  ).toEqual(["t1", "mac/t1", "t2"]);
  live.set("t2", {
    ...quiet,
    labels: { "sj.usage.launch": "different-launch" },
  });
  expect(
    usageRows(live, reports, cache).map(({ terminal }) => terminal.address),
  ).toEqual(["t1", "mac/t1"]);
});

test("Usage labels unnamed agents by provider instead of an automatic numeric tab name", () => {
  const terminal = {
    address: "t1",
    name: "1",
    program: { name: "PowerShell" },
  };
  expect(
    usageAgentName({
      terminal,
      agent: { tab_name: "1" },
      usage: { provider: "muse" },
    }),
  ).toBe("Meta Muse");
  expect(
    usageAgentName({ terminal, agent: { tab_name: "1", app: "claude-code" } }),
  ).toBe("Claude Code");
  expect(
    usageAgentName({ terminal, agent: { tab_name: "Research", app: "codex" } }),
  ).toBe("Research");
});

test("reads llm-gateway quota cards with ISO resetsAt without requiring accountLabel and maps antigravity to 1p+3p", () => {
  const resetIso = new Date(reset).toISOString();
  const expiredIso = new Date(now - 1000).toISOString();
  const quotas = [
    {
      provider: "codex",
      displayName: "Codex",
      plan: "Pro",
      windows: [
        { id: "5h", kind: "5h", used: 32, resetsAt: resetIso },
        { id: "7d", kind: "weekly", used: 55, resetsAt: resetIso },
        { id: "expired", kind: "5h", used: 10, resetsAt: expiredIso },
      ],
    },
    {
      provider: "antigravity-gemini",
      displayName: "Antigravity Gemini",
      plan: "Ultra",
      windows: [
        {
          id: "antigravity-gemini-5h",
          kind: "5h",
          used: 12,
          resetsAt: resetIso,
        },
        {
          id: "antigravity-gemini-weekly",
          kind: "weekly",
          used: 60,
          resetsAt: resetIso,
        },
      ],
    },
    {
      provider: "antigravity-3p",
      displayName: "Antigravity Claude/GPT",
      plan: "Ultra",
      windows: [
        {
          id: "antigravity-3p-5h",
          kind: "5h",
          used: 40,
          resetsAt: resetIso,
        },
        {
          id: "antigravity-3p-weekly",
          kind: "weekly",
          used: 85,
          resetsAt: resetIso,
        },
      ],
    },
  ];

  const codex = accountUsage({ provider: "codex" }, quotas, now);
  expect(codex.account).toBe("Pro");
  expect(codex.limits).toEqual([
    { id: "5h", label: "5-hour", usedPercent: 32, resetsAt: reset },
    { id: "7d", label: "Weekly", usedPercent: 55, resetsAt: reset },
  ]);

  const agy = accountUsage({ provider: "antigravity" }, quotas, now);
  expect(agy.account).toBe("Ultra");
  expect(agy.limits.map((l) => [l.id, l.label, l.usedPercent])).toEqual([
    ["antigravity-gemini-5h", "Gemini 5-hour", 12],
    ["antigravity-gemini-weekly", "Gemini Weekly", 60],
    ["antigravity-3p-5h", "3P 5-hour", 40],
    ["antigravity-3p-weekly", "3P Weekly", 85],
  ]);
  expect(accountUsage({ provider: "codex" }, quotas, reset).limits).toEqual([]);
});

test("merges fleetGraph server usage with local telemetry across all 5 active harnesses", () => {
  const fleetGraph = {
    byTerminal: {
      "karpathy/t1": {
        key: "claude-code:1",
        harness: "claude-code",
        model: "claude-opus-4-6",
        effort: "high",
        usage: {
          latestModel: "claude-opus-4-6",
          turnCount: 14,
          inputTokens: 120_000,
          outputTokens: 8_400,
          costUsd: 1.42,
        },
      },
      "desktop/t2": {
        key: "muse:2",
        harness: "muse",
        model: "astra",
        usage: {
          latestModel: "astra",
          turnCount: 6,
          inputTokens: 9_000,
          outputTokens: 1_200,
          costUsd: 0,
        },
      },
    },
  };
  const merged = mergeFleetUsage(
    { provider: "claude-code", contextUsedPercent: 48 },
    fleetGraph.byTerminal["karpathy/t1"],
  );
  expect(merged).toMatchObject({
    provider: "claude-code",
    model: "claude-opus-4-6",
    effort: "high",
    contextUsedPercent: 48,
    turnCount: 14,
    inputTokens: 120_000,
    outputTokens: 8_400,
    costUsd: 1.42,
  });
  const pres = usagePresentation(merged);
  expect(pres.metrics).toBe("Ctx 48% · ~$1.42");
  expect(pres.details).toContainEqual(["Turns", "14"]);
  expect(pres.details).toContainEqual(["Tokens (in / out)", "120.0k / 8.4k"]);

  const live = new Map([
    ["karpathy/t1", { address: "karpathy/t1" }],
    ["desktop/t2", { address: "desktop/t2" }],
  ]);
  const rows = usageRows(live, new Map(), new Map(), fleetGraph);
  expect(
    rows.map((r) => [r.terminal.address, r.usage?.provider, r.usage?.model]),
  ).toEqual([
    ["karpathy/t1", "claude-code", "claude-opus-4-6"],
    ["desktop/t2", "muse", "astra"],
  ]);
});

test("prefers native values for the same window and fills other matching windows", () => {
  const native = { id: "7d", label: "7-day", usedPercent: 63, resetsAt: reset };
  const other = { id: "5h", label: "5-hour", usedPercent: 20, resetsAt: reset };
  const session = {
    provider: "codex",
    accountLabel: "primary",
    limits: [native],
  };
  const brim = [
    {
      provider: "codex",
      accountLabel: "primary",
      quotaWindows: [weekly, other],
    },
  ];
  expect(accountUsage(session, brim, now).limits).toEqual([native, other]);
});

test("keeps zero measurements and distinguishes launch settings and estimated API cost", () => {
  const usage = {
    model: "gpt-test",
    effort: "high",
    effortSource: "launch",
    contextUsedPercent: 0,
    costUsd: 0,
    costKind: "api-equivalent",
  };
  expect(usagePresentation(usage)).toEqual({
    selection: "gpt-test · high (at launch)",
    metrics: "Ctx 0% · ~$0.00",
    details: [
      ["Model", "gpt-test"],
      ["Effort", "high (at launch)"],
      ["Context used", "0%"],
      ["Estimated cost", "$0.00 · API equivalent"],
    ],
  });
  expect(usagePresentation(null).details[3]).toEqual([
    "Estimated cost",
    undefined,
  ]);
});

test("my-agents render index helpers index kids, cache labels, and resolve priorities", () => {
  const byParent = buildKidsByParent([
    { address: "t1", state: "live", parent: null },
    { address: "t2", state: "live", parent: "t1" },
    { address: "t3", state: "exited", parent: "t1" },
    { address: "t4", state: "live", parent: "t2" },
  ]);
  expect(byParent.get("t1")?.map((k) => k.address)).toEqual(["t2"]);
  expect(byParent.get("t2")?.map((k) => k.address)).toEqual(["t4"]);

  let formatCalls = 0;
  const label = buildLabeler(
    [
      { address: "t1", labels: { "herdr.agent-name": "named-agent" } },
      { address: "t2", labels: {} },
    ],
    [{ id: "s1", tabs: [{ id: "tab1", name: "Work" }] }],
    [
      { tab: "tab1", terminal: "t9", focused: true, title: "shell" },
      {
        tab: "tab1",
        terminal: "t2",
        program: { agent: true },
        title: "claude",
      },
    ],
    (tab, lead) => {
      formatCalls += 1;
      return `${tab.name}:${lead?.title ?? ""}`;
    },
  );
  expect(label({ address: "t1", tab: "tab1" })).toBe("named-agent");
  expect(label({ address: "t2", tab: "tab1" })).toBe("Work:claude");
  expect(label({ address: "t2", tab: "tab1" })).toBe("Work:claude");
  expect(formatCalls).toBe(1);

  const lookup = buildPriorityLookup(
    { t1: "high", t2: "bogus" },
    [{ id: "high", label: "P1" }],
    [
      { id: "high", order: 0 },
      { id: "none", order: 9 },
    ],
  );
  expect(lookup.idOf("t1")).toBe("high");
  expect(lookup.priorityOf("t1")?.label).toBe("P1");
  expect(lookup.bucketOf("t1")?.order).toBe(0);
  expect(lookup.idOf("t2")).toBeNull();
  expect(lookup.bucketOf("t2")?.order).toBe(9);
});
