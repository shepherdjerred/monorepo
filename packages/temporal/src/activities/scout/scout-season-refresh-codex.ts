import { mkdir } from "node:fs/promises";
import nodePath from "node:path";
import { Context } from "@temporalio/activity";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import {
  scoutSeasonRefreshSubprocessExitTotal,
  scoutSeasonRefreshTokensTotal,
} from "#observability/metrics.ts";
import { buildSeasonRefreshPrompt } from "./scout-season-refresh-prompt.ts";
import { createAgentTaskSecretTokenState } from "#activities/agent/agent-task-env.ts";
import {
  remediationAgentEnv,
  remediationDenyReadPaths,
} from "#activities/remediation/codex-pr-remediation-git.ts";
import {
  activityCancellationSignalOrUndefined,
  startToCloseTimeoutMsOrUndefined,
} from "#activities/temporal-context.ts";
import {
  createAgentSecretRefreshHandler,
  createTemporalAgentEventHandler,
} from "#lib/agent-runner/callbacks.ts";
import { runCodexAgentTurn } from "#lib/agent-runner/codex.ts";
import { codexApiAuth } from "#lib/agent-runner/llm-gateway-route.ts";
import {
  AgentTurnExecutionError,
  nonRetryableGenerationFailure,
} from "#lib/agent-runner/errors.ts";
import { providerBudgetFailure } from "#lib/agent-runner/provider-budget.ts";
import { deferAiProviderBudget } from "#observability/metrics-ai-budget.ts";

const HEARTBEAT_INTERVAL_MS = 10_000;

/** Time kept after the agent for a second checkout, the checks and the PR. */
const FOLLOW_UP_MS = 8 * 60_000;

export type SeasonAgentRunInput = {
  /** When the activity started. Its checkout and install use the same time limit. */
  activityStartedAtMs: number;
  workdir: string;
  model: string;
  maxTurns: number;
  seasonsFile: string;
  seasonsTestFile: string;
  changelogFile: string;
  noDriftSentinel: string;
  driftedSentinel: string;
};

export type SeasonAgentRunResult = {
  exitCode: number;
  durationMs: number;
  costUsd: number | undefined;
  numTurns: number | undefined;
  resultText: string;
};

function safeHeartbeat(payload: Record<string, unknown>): void {
  try {
    Context.current().heartbeat(payload);
  } catch {
    // Outside an activity (local dev script): heartbeats are a no-op.
  }
}

/** The agent uses its own checkout and nothing else in the scratch space. */
async function seasonAgentAccess(workdir: string) {
  const agentTmp = nodePath.join(workdir, "node_modules/.tmp");
  await mkdir(agentTmp, { recursive: true });
  return {
    env: { ...remediationAgentEnv(), TMPDIR: agentTmp },
    sandboxPolicy: {
      sandboxMode: "workspace-write",
      networkAccessEnabled: true,
      webSearchMode: "live",
    },
    scopedPermissions: {
      denyReadPaths: remediationDenyReadPaths(),
      unixSockets: [],
    },
  } as const;
}

export async function runSeasonAgent(
  input: SeasonAgentRunInput,
): Promise<SeasonAgentRunResult> {
  const auth = codexApiAuth("scout-season-refresh");
  const prompt = buildSeasonRefreshPrompt({
    today: new Date().toISOString().slice(0, 10),
    workdir: input.workdir,
    seasonsFile: input.seasonsFile,
    seasonsTestFile: input.seasonsTestFile,
    changelogFile: input.changelogFile,
    noDriftSentinel: input.noDriftSentinel,
    driftedSentinel: input.driftedSentinel,
  });
  const access = await seasonAgentAccess(input.workdir);
  const secretState = await createAgentTaskSecretTokenState(undefined);
  const activitySignal = activityCancellationSignalOrUndefined();
  const timeoutController = new AbortController();
  const timeoutMs = startToCloseTimeoutMsOrUndefined();
  const timeoutTimer =
    timeoutMs === undefined
      ? undefined
      : setTimeout(
          () => {
            timeoutController.abort(
              new Error("Season refresh agent used the time it had"),
            );
          },
          Math.max(
            1,
            input.activityStartedAtMs + timeoutMs - FOLLOW_UP_MS - Date.now(),
          ),
        );
  const signal = AbortSignal.any([
    timeoutController.signal,
    ...(activitySignal === undefined ? [] : [activitySignal]),
  ]);
  const startedAtMs = Date.now();
  let eventCount = 0;

  let result;
  try {
    result = await withActivityHeartbeat(
      {
        intervalMs: HEARTBEAT_INTERVAL_MS,
        heartbeat: () => {
          safeHeartbeat({
            phase: "codex-agent-sdk",
            elapsedMs: Date.now() - startedAtMs,
            eventCount,
          });
        },
      },
      () =>
        runCodexAgentTurn({
          service: "temporal",
          callSite: "scout-season-refresh",
          prompt,
          model: input.model,
          maxTurns: input.maxTurns,
          turnBudgetKind: "turns",
          cwd: input.workdir,
          auth,
          signal,
          ...access,
          redactTokens: secretState.tokens,
          beforeEvent: createAgentSecretRefreshHandler(secretState.refresh),
          onEvent: createTemporalAgentEventHandler({
            nextEventCount: () => {
              eventCount += 1;
              return eventCount;
            },
            heartbeat: safeHeartbeat,
          }),
        }),
    );
  } catch (error: unknown) {
    scoutSeasonRefreshSubprocessExitTotal.inc({ exit_code: "sdk_failed" });
    const budget = providerBudgetFailure(error);
    if (
      budget !== undefined &&
      !(
        error instanceof AgentTurnExecutionError && error.possiblyAppliedEffects
      )
    ) {
      throw deferAiProviderBudget("scout-season-refresh", budget);
    }
    if (error instanceof AgentTurnExecutionError && error.generationStarted) {
      throw nonRetryableGenerationFailure(error, "ScoutSeasonRefresh");
    }
    throw error;
  } finally {
    if (timeoutTimer !== undefined) clearTimeout(timeoutTimer);
  }

  scoutSeasonRefreshSubprocessExitTotal.inc({ exit_code: "sdk_success" });
  for (const [direction, count] of [
    ["input", result.usage.inputTokens],
    ["output", result.usage.outputTokens],
    ["cache_create", result.usage.cacheWriteInputTokens],
    ["cache_read", result.usage.cachedInputTokens],
  ] as const) {
    scoutSeasonRefreshTokensTotal.inc({ model: input.model, direction }, count);
  }
  return {
    exitCode: 0,
    durationMs: result.durationMs,
    costUsd: undefined,
    numTurns: result.numTurns,
    resultText: result.finalText ?? "",
  };
}
