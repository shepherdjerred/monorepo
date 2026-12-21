import { afterEach, expect, test, vi } from "vitest";

const mocks = vi.hoisted(() => ({ run: vi.fn(), secrets: vi.fn() }));
vi.mock("#lib/agent-runner/codex.ts", () => ({ runCodexAgentTurn: mocks.run }));
vi.mock("#activities/agent/agent-task-env.ts", () => ({
  createAgentTaskSecretTokenState: mocks.secrets,
  envForTrustedAgent: (env: Record<string, string>) => env,
}));
vi.mock("#activities/agent/agent-task-runtime.ts", () => ({
  activityCancellationSignalOrUndefined: vi.fn(),
  startToCloseTimeoutMsOrUndefined: vi.fn(),
}));
vi.mock("#lib/agent-runner/callbacks.ts", () => ({
  createAgentSecretRefreshHandler: () => vi.fn(),
  createTemporalAgentEventHandler: () => vi.fn(),
}));

import { ProviderBudgetExceeded } from "#lib/agent-runner/provider-budget.ts";
import { readAiProviderBudgetDeferredCount } from "#observability/metrics-ai-budget.ts";
import { runSeasonAgent } from "./scout-season-refresh-codex.ts";

const input = {
  workdir: "/tmp/season-test/monorepo",
  model: "gpt-6-luna",
  maxTurns: 10,
  seasonsFile: "seasons.ts",
  seasonsTestFile: "seasons.test.ts",
  changelogFile: "changelog.tsx",
  noDriftSentinel: "NO_DRIFT",
  driftedSentinel: "DRIFTED",
};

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
      env: {},
      callSite: "scout-season-refresh",
      maxTurns: 10,
      turnBudgetKind: "turns",
      signal: expect.any(AbortSignal),
    }),
  );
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
