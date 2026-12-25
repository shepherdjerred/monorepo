import {
  ApplicationFailure,
  continueAsNew,
  log,
  proxyActivities,
  sleep,
  workflowInfo,
} from "@temporalio/workflow";
import type { TestEngineSummaryActivities } from "#activities/maintenance/test-engine/summary-backfill.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { FIRST_PARTY_OUTAGE_RETRY } from "#workflows/infra/first-party-retry.ts";

const {
  countTestEngineRuns,
  listTestEngineDays,
  compareTestEngineDay,
  recountTestEngineDay,
} = proxyActivities<TestEngineSummaryActivities>({
  // The Scout worker already holds Test Engine's token and may reach it.
  taskQueue: TASK_QUEUES.SCOUT,
  startToCloseTimeout: "3 minutes",
  // Every step can be repeated: counted runs are skipped, and a day is counted
  // from its stored results each time.
  retry: FIRST_PARTY_OUTAGE_RETRY,
});

export type TestEngineSummariesInput = {
  /** Runs counted by one request. */
  readonly runsPerStep?: number;
  /** Time left to uploads and pages between requests. */
  readonly pauseSeconds?: number;
  /** Count days that differ again, then compare them once more. */
  readonly recountDifferingDays?: boolean;
  /** Carried over when a long run continues with a fresh history. */
  readonly countedSoFar?: number;
};

export type TestEngineSummariesResult = {
  readonly runsCounted: number;
  readonly daysCompared: number;
  readonly daysRecounted: readonly string[];
};

/**
 * Fills Test Engine's summary tables for runs stored before they existed, then
 * compares every day with its stored results.
 *
 * Started by hand, once. Test Engine remembers which runs are counted, so
 * cancelling pauses the work and starting again resumes it. It fails when a day
 * still differs, because pages may only read the summaries once all days match.
 */
export async function runTestEngineBackfill(
  input: TestEngineSummariesInput = {},
): Promise<TestEngineSummariesResult> {
  const {
    runsPerStep = 25,
    pauseSeconds = 5,
    recountDifferingDays = false,
  } = input;
  let runsCounted = input.countedSoFar ?? 0;

  for (;;) {
    const { counted, remaining } = await countTestEngineRuns(runsPerStep);
    runsCounted += counted;
    log.info("Test Engine runs counted", { runsCounted, remaining });
    if (remaining === 0) {
      break;
    }
    await sleep(pauseSeconds * 1000);
    if (workflowInfo().continueAsNewSuggested) {
      await continueAsNew<typeof runTestEngineBackfill>({
        ...input,
        countedSoFar: runsCounted,
      });
    }
  }

  const { days } = await listTestEngineDays();
  const differing: string[] = [];
  const daysRecounted: string[] = [];
  for (const day of days) {
    let { matches } = await compareTestEngineDay(day);
    if (!matches && recountDifferingDays) {
      await recountTestEngineDay(day);
      daysRecounted.push(day);
      ({ matches } = await compareTestEngineDay(day));
    }
    if (!matches) {
      differing.push(day);
    }
    await sleep(pauseSeconds * 1000);
  }
  log.info("Test Engine days compared", {
    days: days.length,
    differing,
    daysRecounted,
  });
  if (differing.length > 0) {
    throw ApplicationFailure.nonRetryable(
      `Summaries differ from stored results on ${String(differing.length)} of ${String(days.length)} days: ${differing.join(", ")}`,
      "TestEngineSummariesDiffer",
    );
  }
  return { runsCounted, daysCompared: days.length, daysRecounted };
}
