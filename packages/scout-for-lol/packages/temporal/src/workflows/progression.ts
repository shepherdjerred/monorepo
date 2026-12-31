import { condition, deprecatePatch, setHandler } from "@temporalio/workflow";
import {
  ScoutChallengeRunRecomputeInputSchema,
  ScoutDuelSeriesChangeSchema,
  ScoutDuelSeriesInputSchema,
  ScoutHallBaselineInputSchema,
  type ScoutChallengeRunRecomputeInput,
  type ScoutDuelSeriesInput,
  type ScoutHallBaselineInput,
  type ScoutWorkflowStatus,
} from "#src/contracts.ts";
import { duelSeriesChangedSignal } from "#src/signals.ts";
import { setWorkflowPhase } from "#src/workflow-ui-interceptor.ts";
import { backgroundActivities, lakeActivities } from "./activity-options.ts";

export const SCOUT_CHALLENGE_DUCKDB_DIRECT_PATCH =
  "scout-challenge-duckdb-direct-v1";

export async function scoutHallBaselineWorkflow(
  rawInput: ScoutHallBaselineInput,
): Promise<ScoutWorkflowStatus> {
  const input = ScoutHallBaselineInputSchema.parse(rawInput);
  setWorkflowPhase("**Phase:** building Hall of Fame baselines");
  await lakeActivities(input.stage).runHallBaseline(input);
  setWorkflowPhase("**Phase:** Hall of Fame baseline complete");
  return "completed";
}

export async function scoutChallengeRunRecomputeWorkflow(
  rawInput: ScoutChallengeRunRecomputeInput,
): Promise<ScoutWorkflowStatus> {
  const input = ScoutChallengeRunRecomputeInputSchema.parse(rawInput);
  const activities = lakeActivities(input.stage);
  deprecatePatch(SCOUT_CHALLENGE_DUCKDB_DIRECT_PATCH);
  try {
    setWorkflowPhase("**Phase:** evaluating challenge run in DuckDB");
    await activities.recomputeChallengeRun(input);
  } catch (error) {
    await activities.markChallengeRunRecomputeFailure(input);
    throw error;
  }
  setWorkflowPhase("**Phase:** challenge recomputation complete");
  return "completed";
}

export async function scoutDuelSeriesWorkflow(
  rawInput: ScoutDuelSeriesInput,
): Promise<ScoutWorkflowStatus> {
  const input = ScoutDuelSeriesInputSchema.parse(rawInput);
  const activities = backgroundActivities(input.stage);
  const seenRequests = new Set<string>();
  let changed = false;
  setHandler(duelSeriesChangedSignal, (rawChange) => {
    const change = ScoutDuelSeriesChangeSchema.parse(rawChange);
    if (seenRequests.has(change.requestId)) return;
    seenRequests.add(change.requestId);
    changed = true;
  });
  const hasChanged = () => changed;

  for (;;) {
    // Clear before the Activity is scheduled. A Signal received while the
    // Activity is running then remains visible and forces an immediate second
    // refresh instead of being overwritten after the await.
    changed = false;
    setWorkflowPhase("**Phase:** coordinating duel-series readiness");
    const refreshed = await activities.refreshDuelSeries(input);
    if (refreshed.terminal) return "completed";
    const remainingMs = new Date(refreshed.deadlineAt).getTime() - Date.now();
    if (remainingMs <= 0) {
      await activities.markDuelSeriesOverdue(input);
      return "completed";
    }
    if (hasChanged()) continue;
    const receivedChange = await condition(hasChanged, remainingMs);
    if (!receivedChange) {
      setWorkflowPhase("**Phase:** marking overdue duel series");
      await activities.markDuelSeriesOverdue(input);
      return "completed";
    }
  }
}
