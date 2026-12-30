import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ run: vi.fn(), secrets: vi.fn() }));
vi.mock("#lib/agent-runner/codex.ts", () => ({ runCodexAgentTurn: mocks.run }));
vi.mock("#activities/agent/agent-task-env.ts", () => ({
  createAgentTaskSecretTokenState: mocks.secrets,
}));
vi.mock("#activities/temporal-context.ts", () => ({
  activityCancellationSignalOrUndefined: vi.fn(),
  startToCloseTimeoutMsOrUndefined: vi.fn(),
}));
vi.mock("#lib/agent-runner/callbacks.ts", () => ({
  createAgentSecretRefreshHandler: () => vi.fn(),
  createTemporalAgentEventHandler: () => vi.fn(),
}));

import {
  AgentTurnExecutionError,
  agentTurnExecutionError,
} from "#lib/agent-runner/errors.ts";
import { ProviderBudgetExceeded } from "#lib/agent-runner/provider-budget.ts";
import { readAiProviderBudgetDeferredCount } from "#observability/metrics-ai-budget.ts";
import { remediationDenyReadPaths } from "#activities/remediation/codex-pr-remediation-git.ts";
import { startToCloseTimeoutMsOrUndefined } from "#activities/temporal-context.ts";
import { runSeasonAgent } from "./scout-season-refresh-codex.ts";

const input = {
  activityStartedAtMs: Date.now(),
  workdir: await mkdtemp(path.join(tmpdir(), "season-codex-test-")),
  model: "gpt-6-luna",
  maxTurns: 10,
  seasonsFile: "seasons.ts",
  seasonsTestFile: "seasons.test.ts",
  changelogFile: "changelog.tsx",
  noDriftSentinel: "NO_DRIFT",
  driftedSentinel: "DRIFTED",
};

afterAll(async () => {
  await rm(input.workdir, { recursive: true, force: true });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

test("the season worker authenticates directly with OpenAI", async () => {
  vi.stubEnv("TEMPORAL_NAMESPACE", "prod");
  vi.stubEnv("OPENAI_API_KEY", "fixture-shared-key");
  vi.stubEnv("OPENAI_API_KEY_SCOUT_SEASON_REFRESH", "fixture-scout-season-key");
  mocks.secrets.mockResolvedValue({ tokens: [], refresh: vi.fn() });
  mocks.run.mockResolvedValue({
    durationMs: 1,
    numTurns: 1,
    finalText: "NO_DRIFT",
    usage: {
      inputTokens: 1,
      outputTokens: 1,
      cachedInputTokens: 0,
      cacheWriteInputTokens: 0,
    },
  });
  expect(await runSeasonAgent(input)).toMatchObject({
    exitCode: 0,
    resultText: "NO_DRIFT",
  });
  expect(mocks.run).toHaveBeenCalledWith(
    expect.objectContaining({
      auth: { kind: "openai-api-key", apiKey: "fixture-scout-season-key" },
      env: expect.objectContaining({
        PATH: expect.any(String),
        TMPDIR: path.join(input.workdir, "node_modules/.tmp"),
      }),
      sandboxPolicy: {
        sandboxMode: "workspace-write",
        networkAccessEnabled: true,
        webSearchMode: "live",
      },
      scopedPermissions: {
        denyReadPaths: remediationDenyReadPaths(),
        unixSockets: [],
      },
      callSite: "scout-season-refresh",
      maxTurns: 10,
      turnBudgetKind: "turns",
      signal: expect.any(AbortSignal),
    }),
  );
});

test("the agent's environment names no worker credential", async () => {
  vi.stubEnv("TEMPORAL_NAMESPACE", "prod");
  vi.stubEnv("OPENAI_API_KEY_SCOUT_SEASON_REFRESH", "fixture-scout-season-key");
  const secrets = [
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "TEST_ENGINE_INGEST_TOKEN",
    "MERGE_SCOUT_TIPS_TOKEN",
    "GITHUB_APP_PRIVATE_KEY",
    "A_SECRET_ADDED_LATER",
  ];
  for (const name of secrets) vi.stubEnv(name, `dummy-${name}`);
  mocks.secrets.mockResolvedValue({ tokens: [], refresh: vi.fn() });
  let printed = "";
  mocks.run.mockImplementation(
    async (turn: { env: Record<string, string> }) => {
      const agent = Bun.spawn(["env"], { env: turn.env, windowsHide: true });
      printed = await new Response(agent.stdout).text();
      return {
        durationMs: 1,
        numTurns: 1,
        finalText: "NO_DRIFT",
        usage: {
          inputTokens: 1,
          outputTokens: 1,
          cachedInputTokens: 0,
          cacheWriteInputTokens: 0,
        },
      };
    },
  );
  await runSeasonAgent(input);
  expect(printed).toContain("PATH=");
  expect(printed).not.toContain("dummy-");
  for (const name of secrets) expect(printed).not.toContain(name);
});

test("the agent leaves the follow-up its time after a slow checkout", async () => {
  vi.stubEnv("TEMPORAL_NAMESPACE", "prod");
  vi.stubEnv("OPENAI_API_KEY_SCOUT_SEASON_REFRESH", "fixture-scout-season-key");
  mocks.secrets.mockResolvedValue({ tokens: [], refresh: vi.fn() });
  mocks.run.mockRejectedValue(new Error("ended"));
  vi.mocked(startToCloseTimeoutMsOrUndefined).mockReturnValueOnce(30 * 60_000);
  const timers = vi.spyOn(globalThis, "setTimeout");
  try {
    await expect(
      runSeasonAgent({
        ...input,
        activityStartedAtMs: Date.now() - 10 * 60_000,
      }),
    ).rejects.toThrow("ended");
    // Of 30 minutes, 10 are used and 8 are kept.
    const delay = timers.mock.calls
      .map(([, ms]) => ms ?? 0)
      .find((ms) => ms > 60_000);
    expect(delay).toBeGreaterThan(11.9 * 60_000);
    expect(delay).toBeLessThanOrEqual(12 * 60_000);
  } finally {
    timers.mockRestore();
  }
});

test("missing OpenAI authentication fails before the agent runs", async () => {
  vi.stubEnv("TEMPORAL_NAMESPACE", "prod");
  vi.stubEnv("OPENAI_API_KEY", "fixture-shared-key");
  vi.stubEnv("OPENAI_API_KEY_SCOUT_SEASON_REFRESH", undefined);
  await expect(runSeasonAgent(input)).rejects.toThrow(
    "OPENAI_API_KEY_SCOUT_SEASON_REFRESH is required for scout-season-refresh",
  );
  expect(mocks.run).not.toHaveBeenCalled();
  expect(mocks.secrets).not.toHaveBeenCalled();
});

test("provider budget failure increments deferred metric and throws ProviderBudgetDeferred", async () => {
  vi.stubEnv("TEMPORAL_NAMESPACE", "prod");
  vi.stubEnv("OPENAI_API_KEY_SCOUT_SEASON_REFRESH", "fixture-scout-season-key");
  mocks.secrets.mockResolvedValue({ tokens: [], refresh: vi.fn() });
  mocks.run.mockRejectedValue(
    new ProviderBudgetExceeded("project_spend_limit_exceeded"),
  );
  const before = await readAiProviderBudgetDeferredCount(
    "scout-season-refresh",
    "project_spend_limit_exceeded",
  );

  await expect(runSeasonAgent(input)).rejects.toMatchObject({
    nonRetryable: true,
    type: "ProviderBudgetDeferred",
  });

  const after = await readAiProviderBudgetDeferredCount(
    "scout-season-refresh",
    "project_spend_limit_exceeded",
  );
  expect(after).toBe(before + 1);
});

test("llm-gateway budget_exceeded after turn.started defers instead of failing as billed generation", async () => {
  vi.stubEnv("TEMPORAL_NAMESPACE", "prod");
  vi.stubEnv("OPENAI_API_KEY_SCOUT_SEASON_REFRESH", "fixture-scout-season-key");
  mocks.secrets.mockResolvedValue({ tokens: [], refresh: vi.fn() });
  mocks.run.mockRejectedValue(
    agentTurnExecutionError({
      provider: "codex",
      cause: new Error(
        "unexpected status 429 Too Many Requests: budget exceeded: daily budget hard limit ($5.0000) reached for key 'temporal-scout-season-refresh' (spent $5.0100), url: http://llm-gateway:7480/openai/v1/responses",
      ),
      generationStarted: true,
      possiblyAppliedEffects: false,
      messagePrefix: "Codex Agent SDK run failed",
    }),
  );
  const before = await readAiProviderBudgetDeferredCount(
    "scout-season-refresh",
    "budget_exceeded",
  );

  await expect(runSeasonAgent(input)).rejects.toMatchObject({
    nonRetryable: true,
    type: "ProviderBudgetDeferred",
  });

  const after = await readAiProviderBudgetDeferredCount(
    "scout-season-refresh",
    "budget_exceeded",
  );
  expect(after).toBe(before + 1);
});

test("budget_exceeded after possiblyAppliedEffects still throws ScoutSeasonRefreshPossiblyAppliedFailure", async () => {
  vi.stubEnv("TEMPORAL_NAMESPACE", "prod");
  vi.stubEnv("OPENAI_API_KEY_SCOUT_SEASON_REFRESH", "fixture-scout-season-key");
  mocks.secrets.mockResolvedValue({ tokens: [], refresh: vi.fn() });
  mocks.run.mockRejectedValue(
    new AgentTurnExecutionError(
      "Codex Agent SDK run failed: budget exceeded: daily budget hard limit ($5.0000) reached for key 'temporal-scout-season-refresh' (spent $5.0100)",
      {
        provider: "codex",
        generationStarted: true,
        possiblyAppliedEffects: true,
        authOrQuotaFailure: true,
      },
    ),
  );

  await expect(runSeasonAgent(input)).rejects.toMatchObject({
    nonRetryable: true,
    type: "ScoutSeasonRefreshPossiblyAppliedFailure",
  });
});
