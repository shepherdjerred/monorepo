import { expect, test } from "vitest";
import mine from "../../private_dot_config/herdr-app/layouts/mine.json";
import {
  accountUsage,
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
  const usage = { provider: "kimi" };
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
      usage: { provider: "kimi" },
    }),
  ).toBe("Kimi Code");
  expect(
    usageAgentName({ terminal, agent: { tab_name: "1", app: "claude-code" } }),
  ).toBe("Claude Code");
  expect(
    usageAgentName({ terminal, agent: { tab_name: "Research", app: "codex" } }),
  ).toBe("Research");
});

test("uses fresh Brim windows only for an exact provider and account match", () => {
  const plain = { provider: "codex", quotaWindows: [weekly] };
  const otherAccount = { ...plain, accountLabel: "secondary" };
  const otherProvider = {
    ...plain,
    provider: "cursor",
    accountLabel: "primary",
  };
  const stale = { provider: "codex", accountLabel: "primary" };
  const matching = { ...plain, accountLabel: "primary" };
  const session = { provider: "codex", accountLabel: "primary" };
  expect(accountUsage({ provider: "codex" }, [plain], now)).toEqual({
    account: "Account unverified",
    limits: [],
  });
  expect(
    accountUsage(session, [otherAccount, otherProvider, stale], now).limits,
  ).toEqual([]);
  expect(
    accountUsage(session, [matching, otherAccount, otherProvider], now).limits,
  ).toEqual([weekly]);
  expect(accountUsage(session, [matching], reset).limits).toEqual([]);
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
