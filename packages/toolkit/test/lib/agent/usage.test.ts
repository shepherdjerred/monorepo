import { appendFile, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import {
  listTerminalFacts,
  type HerdrTerminalFacts,
} from "#lib/agent/herdr.ts";
import {
  defaultAgentReporterPaths,
  writePrivateJson,
} from "#lib/agent/state.ts";
import {
  applyCodexUsageEvent,
  CodexUsageSummarySchema,
} from "#lib/agent/usage-codex-events.ts";
import { readAgentUsage } from "#lib/agent/usage.ts";

const testHomes: string[] = [];

async function testHome(): Promise<string> {
  const home = await mkdtemp(path.join(os.tmpdir(), "agent-usage-"));
  testHomes.push(home);
  return home;
}

afterEach(async () => {
  for (const home of testHomes.splice(0)) {
    await rm(home, { recursive: true, force: true });
  }
});

function terminal(
  address: string,
  app = "codex",
  extra: Partial<HerdrTerminalFacts> = {},
): HerdrTerminalFacts {
  return {
    address,
    argv: [app],
    created_ms: 100,
    cwd: "/same-directory",
    state: "live",
    status: { app },
    ...extra,
  };
}

function line(type: string, payload: unknown): string {
  return `${JSON.stringify({ type, payload })}\n`;
}

function usage(input: number, output: number) {
  return {
    input_tokens: input,
    output_tokens: output,
    total_tokens: input + output,
  };
}

function tokenCount(
  last: ReturnType<typeof usage>,
  total: ReturnType<typeof usage>,
  rateLimits?: unknown,
): string {
  return line("event_msg", {
    type: "token_count",
    info: {
      last_token_usage: last,
      total_token_usage: total,
      model_context_window: 112_000,
    },
    rate_limits: rateLimits,
  });
}

const mixedTerminalList = () =>
  Promise.resolve([
    terminal("t1", "claude-code", {
      argv: [
        "claude",
        "--model=opus",
        "--effort",
        "high",
        "--",
        "--model",
        "user-prompt",
      ],
      labels: { "sj.usage.launch": "current-session" },
    }),
    terminal("macbook/t1"),
    terminal("t2", "codex", { state: "finished" }),
  ]);

test("batches discovery through terminal.list with stdin and hides core error payloads", async () => {
  const facts = terminal("t1");
  const list = await listTerminalFacts((args, options) => {
    expect(args).toEqual(["hc", "connect"]);
    expect(JSON.parse(options?.stdin ?? "")).toEqual({
      jsonrpc: "2.0",
      id: 1,
      method: "terminal.list",
      params: {},
    });
    return Promise.resolve({
      exitCode: 0,
      stdout: JSON.stringify({ id: 1, result: { terminals: [facts] } }),
      stderr: "",
    });
  });
  expect(list).toEqual([facts]);
  await expect(
    listTerminalFacts(() =>
      Promise.resolve({
        exitCode: 127,
        stdout: "",
        stderr: "private core detail",
      }),
    ),
  ).rejects.toThrow(/^Herdr terminal discovery exited 127$/u);
});

test("filters remote and finished terminals and ignores unverified snapshots", async () => {
  const home = await testHome();
  const reporter = defaultAgentReporterPaths(home);
  await writePrivateJson(path.join(reporter.root, "usage", "t1.json"), {
    launchId: "prior-session",
    session: {
      provider: "claude-code",
      model: "previous-model",
      costUsd: 10,
      transcript: "raw content",
    },
  });
  const list = mixedTerminalList;
  expect(await readAgentUsage([], { home, list })).toEqual({
    terminals: {
      t1: {
        provider: "claude-code",
        model: "opus",
        modelSource: "launch",
        effort: "high",
        effortSource: "launch",
      },
    },
  });
  await expect(readAgentUsage(["macbook/t1"], { home, list })).rejects.toThrow(
    "expects local Herdr terminal IDs",
  );
});

test("uses only the current managed process and exposes display fields from snapshots", async () => {
  const home = await testHome();
  const reporter = defaultAgentReporterPaths(home);
  const labels = {
    "sj.usage.launch": "present",
    "sj.usage.pid": "7",
    "sj.usage.provider": "cursor",
  };
  await writePrivateJson(path.join(reporter.root, "usage", "t1.json"), {
    launchId: "present",
    session: {
      provider: "cursor",
      sessionId: "current",
      model: "Grok Build",
      modelSource: "live",
      costUsd: 0.01,
      limits: [
        { id: "past", label: "5-hour", usedPercent: 95, resetsAt: 100 },
        { id: "week", label: "Weekly", usedPercent: 2, resetsAt: 120 },
      ],
      transcript: "private transcript",
    },
  });
  const opts = (pid: number) => ({
    home,
    now: 100,
    list: () =>
      Promise.resolve([
        terminal("t1", "grok", {
          labels,
          foreground: { name: "grok", argv: ["grok"], pid },
        }),
      ]),
  });
  expect(await readAgentUsage(["t1"], opts(7))).toEqual({
    terminals: {
      t1: {
        provider: "cursor",
        model: "Grok Build",
        modelSource: "live",
        sessionId: "current",
        costUsd: 0.01,
        limits: [
          { id: "week", label: "Weekly", usedPercent: 2, resetsAt: 120 },
        ],
      },
    },
  });
  expect(await readAgentUsage(["t1"], opts(9))).toEqual({
    terminals: { t1: { provider: "grok" } },
  });
});

test("deduplicates Codex quota updates and refreshes current context after compaction", async () => {
  const home = await testHome();
  const reporter = defaultAgentReporterPaths(home);
  const rollout = path.join(home, "rollout.jsonl");
  const labels = { "sj.usage.launch": "current" };
  for (const [id, sessionId] of [
    ["t1", "thread-1"],
    ["t2", "thread-2"],
  ] as const) {
    await writePrivateJson(path.join(reporter.sessionsDir, `${id}.json`), {
      agentKey: `codex:${sessionId}`,
      harness: "codex",
      sessionId,
      launchId: "current",
      hcTerminal: id,
      sessionFile: rollout,
    });
  }
  const limits = {
    limit_id: "codex",
    primary: { window_minutes: 300, used_percent: 38, resets_at: 10 },
    secondary: { window_minutes: 10_080, used_percent: 51, resets_at: 20 },
  };
  const count = usage(31_000, 1000);
  await Bun.write(
    rollout,
    line("session_meta", { id: "thread-1" }) +
      line("turn_context", { model: "gpt-6.2-sol", effort: "high" }) +
      line("token_usage_record", {
        turn_token_usage: usage(10_000, 100),
        thread_token_usage: usage(31_100, 1000),
      }) +
      tokenCount(count, count) +
      line("token_usage_record", {
        turn_token_usage: usage(10_000, 100),
        thread_token_usage: usage(31_100, 1000),
      }) +
      tokenCount(count, count, limits),
  );
  const opts = {
    home,
    list: () =>
      Promise.resolve([
        terminal("t1", "codex", { labels }),
        terminal("t2", "codex", { labels }),
      ]),
    now: 0,
  };
  const result = await readAgentUsage([], opts);
  expect(result.terminals["t1"]).toMatchObject({
    model: "gpt-6.2-sol",
    effort: "high",
    contextUsedPercent: 20,
    costKind: "api-equivalent",
    costScope: "session",
    limits: [
      {
        id: "codex:primary",
        label: "5-hour",
        usedPercent: 38,
        resetsAt: 10_000,
      },
      {
        id: "codex:secondary",
        label: "Weekly",
        usedPercent: 51,
        resetsAt: 20_000,
      },
    ],
  });
  const cost = result.terminals["t1"]?.costUsd;
  expect(cost).toBeCloseTo(0.072, 6);
  expect(result.terminals["t2"]).toEqual({
    provider: "codex",
    sessionId: "thread-2",
  });

  const compaction = tokenCount(usage(12_500, 0), count).trimEnd();
  await appendFile(rollout, compaction);
  const pendingCompaction = await readAgentUsage(["t1"], opts);
  expect(pendingCompaction.terminals["t1"]?.contextUsedPercent).toBe(20);
  await appendFile(rollout, "\n");
  const afterCompaction = await readAgentUsage(["t1"], opts);
  expect(afterCompaction.terminals["t1"]).toMatchObject({
    contextUsedPercent: 0,
    costUsd: cost,
  });

  await appendFile(
    rollout,
    line("event_msg", {
      type: "thread_settings_applied",
      thread_settings: { model: "unknown-price", reasoning_effort: "medium" },
    }) + tokenCount(usage(500, 500), usage(31_500, 1500)),
  );
  const afterSwitch = await readAgentUsage(["t1"], opts);
  const unpriced = afterSwitch.terminals["t1"];
  expect(unpriced).toMatchObject({
    model: "unknown-price",
    effort: "medium",
  });
  expect(unpriced?.costUsd).toBeUndefined();
});

test("prices historical Codex rollout events using record timestamps", () => {
  const summary = CodexUsageSummarySchema.parse({});
  applyCodexUsageEvent(
    summary,
    { type: "turn_context", payload: { model: "gpt-5.6-sol" } },
    "rollout.jsonl",
  );
  const turn = usage(100_000, 100_000);
  applyCodexUsageEvent(
    summary,
    {
      timestamp: "2026-10-01T12:00:00Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        info: { last_token_usage: turn, total_token_usage: turn },
      },
    },
    "rollout.jsonl",
  );
  // Promo rate: $4/M input + $20/M output = $2.40 for 100k/100k.
  expect(summary.tokenCount?.costUsd).toBeCloseTo(2.4, 6);

  applyCodexUsageEvent(
    summary,
    {
      timestamp: "2026-12-05T12:00:00Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          last_token_usage: turn,
          total_token_usage: usage(200_000, 200_000),
        },
      },
    },
    "rollout.jsonl",
  );
  // Standard rate: $5/M input + $30/M output = $3.50 (+ $2.40 = $5.90).
  expect(summary.tokenCount?.costUsd).toBeCloseTo(5.9, 6);
});
