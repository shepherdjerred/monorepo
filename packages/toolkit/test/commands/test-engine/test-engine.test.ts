import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const TOOLKIT_BIN = fileURLToPath(
  new URL("../../../src/index.ts", import.meta.url),
);

const RUN_SUMMARY = {
  id: "run-001",
  pipelineNumber: 412,
  workflow: "verify-unit",
  testClass: "unit",
  trigger: "pr",
  coverageScope: "unit",
  commitSha: "abcdef1234567890",
  branch: "feat/demo",
  event: "pull_request",
  prNumber: 7899,
  status: "flaky",
  durationMs: 92_000,
  startedAt: "2026-12-30T17:00:00.000Z",
  ingestedAt: "2026-12-30T17:02:00.000Z",
  s3Prefix: "runs/412",
  totalCases: 120,
  passedCases: 118,
  failedCases: 1,
  flakyCases: 1,
  skippedCases: 0,
  lineCoveragePct: 84.5,
};

const RUN_DETAIL = {
  run: RUN_SUMMARY,
  coverage: {
    scope: "unit",
    totalLines: 1000,
    coveredLines: 845,
    linePct: 84.5,
    totalFunctions: 200,
    coveredFunctions: 170,
    functionPct: 85,
    totalBranches: 300,
    coveredBranches: 240,
    branchPct: 80,
    workspaces: [{ workspace: "packages/toolkit" }],
  },
  executions: [
    {
      id: "exec-1",
      testCaseId: "tc-1",
      workspace: "packages/toolkit",
      suiteName: "cli.test.ts",
      caseName: "handles timeout",
      filePath: "test/cli.test.ts",
      runner: "vitest",
      status: "failed",
      durationMs: 3200,
      retries: 1,
      failureKind: "timeout",
      failureMessage: "Timed out waiting for response",
    },
  ],
};

const FLAKY_ROWS = [
  {
    testCaseId: "tc-1",
    workspace: "packages/toolkit",
    suiteName: "cli.test.ts",
    caseName: "handles timeout",
    filePath: "test/cli.test.ts",
    runner: "vitest",
    totalExecutions: 20,
    flakyExecutions: 3,
    failedExecutions: 1,
    flakeRate: 15,
    avgDurationMs: 2400,
    lastSeenAt: "2026-12-30T17:00:00.000Z",
    latestFailureKind: "timeout",
    latestFailureMessage: "Timed out waiting for response",
  },
];

const SLOW_ROWS = [
  {
    testCaseId: "tc-9",
    workspace: "packages/hub",
    suiteName: "sync.test.ts",
    caseName: "reconciles cluster",
    filePath: "src/sync.test.ts",
    runner: "vitest",
    executions: 14,
    p50DurationMs: 4200,
    p95DurationMs: 12_500,
    maxDurationMs: 18_000,
    avgDurationMs: 5600,
    lastSeenAt: "2026-12-30T16:30:00.000Z",
  },
];

const OVERVIEW_SUMMARY = {
  windowDays: 14,
  totalRuns: 48,
  passedRuns: 44,
  failedRuns: 2,
  flakyRuns: 2,
  runPassRate: 91.7,
  mainTotalRuns: 10,
  mainPassedRuns: 10,
  mainPassRate: 100,
  nightlyWorkflowCount: 3,
  nightlyPassedCount: 3,
  nightlyWorkflows: ["nightly-e2e", "nightly-extended", "nightly-unit"],
  avgRunDurationMs: 185_000,
  latestLineCoveragePct: 84.5,
  coverageByScope: [
    {
      scope: "unit",
      latestLinePct: 84.5,
      deltaLinePct: 0.4,
      workspaceCount: 18,
    },
  ],
  evalSuitesTotal: 4,
  evalSuitesPassing: 4,
  evalSuitesStale: 0,
  workspaces: ["packages/toolkit", "packages/hub"],
};

function readText(stream: ReadableStream<Uint8Array>): Promise<string> {
  return new Response(stream).text();
}

async function invokeTestEngineCli(
  argv: readonly string[],
  options?: { origin?: string; env?: Record<string, string | undefined> },
): Promise<{ code: number; stdout: string; stderr: string }> {
  const cmd = ["bun", TOOLKIT_BIN, "test-engine", ...argv];
  if (options?.origin !== undefined) cmd.push("--url", options.origin);
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries({
    ...Bun.env,
    TEST_ENGINE_URL: undefined,
    ...options?.env,
  })) {
    if (v !== undefined) env[k] = v;
  }
  const proc = Bun.spawn(cmd, {
    env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const stdoutPromise = readText(proc.stdout);
  const stderrPromise = readText(proc.stderr);
  const code = await proc.exited;
  return { code, stdout: await stdoutPromise, stderr: await stderrPromise };
}

function startMockTestEngineServer() {
  const calls: { procedure: string; input: unknown }[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url);
      if (!url.pathname.startsWith("/trpc/")) {
        return Response.json({ error: "not found" }, { status: 404 });
      }
      const procedure = url.pathname.slice("/trpc/".length);
      const rawInput = url.searchParams.get("input");
      const input: unknown =
        rawInput === null ? undefined : JSON.parse(rawInput);
      calls.push({ procedure, input });
      if (procedure === "overview.summary") {
        return Response.json({ result: { data: OVERVIEW_SUMMARY } });
      }
      if (procedure === "runs.list") {
        return Response.json({ result: { data: [RUN_SUMMARY] } });
      }
      if (procedure === "runs.detail") {
        const id =
          typeof input === "object" && input !== null && "id" in input
            ? String(input.id)
            : "";
        if (id === "missing-run") {
          return Response.json(
            {
              error: {
                code: -32_004,
                message: "Test run missing-run not found",
                data: {
                  code: "NOT_FOUND",
                  httpStatus: 404,
                  path: "runs.detail",
                },
              },
            },
            { status: 404 },
          );
        }
        return Response.json({ result: { data: RUN_DETAIL } });
      }
      if (procedure === "flakes.list") {
        return Response.json({ result: { data: FLAKY_ROWS } });
      }
      if (procedure === "tests.slowest") {
        return Response.json({ result: { data: SLOW_ROWS } });
      }
      return Response.json(
        { error: `unexpected ${procedure}` },
        { status: 404 },
      );
    },
  });
  return {
    origin: `http://127.0.0.1:${String(server.port)}`,
    calls,
    stop: () => server.stop(true),
  };
}

describe("toolkit test-engine CLI", () => {
  test("summary renders text and JSON and forwards window/trigger", async () => {
    const srv = startMockTestEngineServer();
    try {
      const text = await invokeTestEngineCli(
        ["summary", "--window", "30", "--trigger", "main"],
        { origin: srv.origin },
      );
      expect(text.code).toBe(0);
      expect(text.stdout).toContain("Test Engine Summary (14d window)");
      expect(text.stdout).toContain("passRate=91.7%");
      expect(text.stdout).toContain("coverage[unit]: 84.5% delta=+0.4%");
      expect(srv.calls.at(-1)).toEqual({
        procedure: "overview.summary",
        input: { windowDays: 30, trigger: "main" },
      });

      const json = await invokeTestEngineCli(["summary", "--json"], {
        env: { TEST_ENGINE_URL: srv.origin },
      });
      expect(json.code).toBe(0);
      expect(JSON.parse(json.stdout)).toEqual(OVERVIEW_SUMMARY);
      expect(srv.calls.at(-1)).toEqual({
        procedure: "overview.summary",
        input: { windowDays: 14 },
      });
    } finally {
      await srv.stop();
    }
  });

  test("runs and show query runs.list and runs.detail with filters and errors", async () => {
    const srv = startMockTestEngineServer();
    try {
      const runs = await invokeTestEngineCli(
        [
          "runs",
          "--workflow",
          "verify-unit",
          "--branch",
          "feat/demo",
          "--status",
          "flaky",
          "--test-class",
          "unit",
          "--trigger",
          "pr",
          "--limit",
          "25",
        ],
        { origin: srv.origin },
      );
      expect(runs.code).toBe(0);
      expect(runs.stdout).toContain("run-001 [flaky] verify-unit");
      expect(runs.stdout).toContain("pr=#7899");
      expect(runs.stdout).toContain("cov=84.5%");
      expect(srv.calls.at(-1)).toEqual({
        procedure: "runs.list",
        input: {
          workflow: "verify-unit",
          branch: "feat/demo",
          status: "flaky",
          testClass: "unit",
          trigger: "pr",
          limit: 25,
        },
      });

      const show = await invokeTestEngineCli(["show", "run-001"], {
        origin: srv.origin,
      });
      expect(show.code).toBe(0);
      expect(show.stdout).toContain(
        "Run run-001 [flaky] verify-unit (pipeline #412)",
      );
      expect(show.stdout).toContain("Coverage (unit): lines=84.5%");
      expect(show.stdout).toContain(
        "[failed] packages/toolkit :: cli.test.ts > handles timeout",
      );

      const showJson = await invokeTestEngineCli(
        ["show", "run-001", "--json"],
        {
          origin: srv.origin,
        },
      );
      expect(showJson.code).toBe(0);
      expect(JSON.parse(showJson.stdout)).toEqual(RUN_DETAIL);

      const missing = await invokeTestEngineCli(["show", "missing-run"], {
        origin: srv.origin,
      });
      expect(missing.code).not.toBe(0);
      expect(missing.stderr).toContain("Test run missing-run not found");
    } finally {
      await srv.stop();
    }
  });

  test("flaky and slow query flakes.list and tests.slowest", async () => {
    const srv = startMockTestEngineServer();
    try {
      const flaky = await invokeTestEngineCli(
        [
          "flaky",
          "--window",
          "7",
          "--workspace",
          "packages/toolkit",
          "--runner",
          "vitest",
          "--limit",
          "10",
        ],
        { origin: srv.origin },
      );
      expect(flaky.code).toBe(0);
      expect(flaky.stdout).toContain(
        "packages/toolkit :: cli.test.ts > handles timeout",
      );
      expect(flaky.stdout).toContain("flakeRate=15.0% (3/20)");
      expect(srv.calls.at(-1)).toEqual({
        procedure: "flakes.list",
        input: {
          windowDays: 7,
          workspace: "packages/toolkit",
          runner: "vitest",
          limit: 10,
        },
      });

      const slow = await invokeTestEngineCli(
        ["slow", "--window", "30", "--limit", "5", "--json"],
        { origin: srv.origin },
      );
      expect(slow.code).toBe(0);
      expect(JSON.parse(slow.stdout)).toEqual(SLOW_ROWS);
      expect(srv.calls.at(-1)).toEqual({
        procedure: "tests.slowest",
        input: { windowDays: 30, limit: 5 },
      });
    } finally {
      await srv.stop();
    }
  });

  test("help and client-side validation errors require no network", async () => {
    const help = await invokeTestEngineCli(["--help"]);
    expect(help.code).toBe(0);
    expect(help.stdout).toContain("toolkit test-engine summary");
    expect(help.stdout).toContain("toolkit test-engine flaky");

    const badWindow = await invokeTestEngineCli(["flaky", "--window", "90"]);
    expect(badWindow.code).not.toBe(0);
    expect(badWindow.stderr).toContain("--window must be 7, 14, or 30");

    const badLimit = await invokeTestEngineCli(["runs", "--limit", "999"]);
    expect(badLimit.code).not.toBe(0);
    expect(badLimit.stderr).toContain(
      "--limit must be an integer between 1 and 200",
    );

    const missingId = await invokeTestEngineCli(["show"]);
    expect(missingId.code).not.toBe(0);
    expect(missingId.stderr).toContain(
      "Usage: toolkit test-engine show <runId>",
    );

    const unknown = await invokeTestEngineCli(["bogus"]);
    expect(unknown.code).not.toBe(0);
    expect(unknown.stderr).toContain("Unknown test-engine subcommand: bogus");
  });
});
