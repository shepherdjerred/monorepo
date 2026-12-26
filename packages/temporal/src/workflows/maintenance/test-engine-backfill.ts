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
  /** Count and compare only this UTC day. */
  readonly day?: string;
  /** Runs counted by one request. */
  readonly runsPerStep?: number;
  /** Time left to uploads and pages between requests. */
  readonly pauseSeconds?: number;
  /** Count days that differ again, then compare them once more. */
  readonly recountDifferingDays?: boolean;
  /** Carried over when a long run continues with a fresh history. */
  readonly countedSoFar?: number;
  /** Carried over too: uploads in trouble before this don't stop the work. */
  readonly watchUploadsSince?: string;
};

export type TestEngineSummariesResult = {
  readonly runsCounted: number;
  readonly daysCompared: number;
  readonly daysRecounted: readonly string[];
};

/** Stops the work when an upload failed or was slow while it was running. */
function stopForUploads(
  since: string,
  troubled: { readonly at: string; readonly reason: string } | null,
): void {
  if (troubled !== null && Date.parse(troubled.at) >= Date.parse(since)) {
    throw ApplicationFailure.nonRetryable(
      `Stopped because ${troubled.reason} (${troubled.at}). Counted runs stay counted, so starting again resumes.`,
      "TestEngineUploadsTroubled",
    );
  }
}

async function compareDays(
  days: readonly string[],
  options: {
    readonly pauseSeconds: number;
    readonly recountDifferingDays: boolean;
    readonly watchUploadsSince: string;
  },
): Promise<{ readonly daysRecounted: readonly string[] }> {
  const differing: string[] = [];
  const daysRecounted: string[] = [];
  for (const day of days) {
    let { matches, troubled } = await compareTestEngineDay(day);
    if (!matches && options.recountDifferingDays) {
      await recountTestEngineDay(day);
      daysRecounted.push(day);
      ({ matches, troubled } = await compareTestEngineDay(day));
    }
    stopForUploads(options.watchUploadsSince, troubled);
    if (!matches) {
      differing.push(day);
    }
    await sleep(options.pauseSeconds * 1000);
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
  return { daysRecounted };
}

/**
 * Fills Test Engine's summary tables for runs stored before they existed, then
 * compares every day with its stored results.
 *
 * Started by hand, once. Test Engine remembers which runs are counted, so
 * cancelling pauses the work and starting again resumes it. It stops itself when
 * an upload fails or is slow for its size. It also fails when a day still differs, because pages may only read the summaries once all days match.
 */
export async function runTestEngineBackfill(
  input: TestEngineSummariesInput = {},
): Promise<TestEngineSummariesResult> {
  const {
    day: onlyDay,
    runsPerStep = 5,
    pauseSeconds = 5,
    recountDifferingDays = false,
    watchUploadsSince = new Date().toISOString(),
  } = input;
  let runsCounted = input.countedSoFar ?? 0;

  for (;;) {
    const { counted, remaining, troubled } = await countTestEngineRuns({
      limit: runsPerStep,
      day: onlyDay,
    });
    runsCounted += counted;
    log.info("Test Engine runs counted", { runsCounted, remaining });
    stopForUploads(watchUploadsSince, troubled);
    if (remaining === 0) {
      break;
    }
    await sleep(pauseSeconds * 1000);
    if (workflowInfo().continueAsNewSuggested) {
      await continueAsNew<typeof runTestEngineBackfill>({
        ...input,
        countedSoFar: runsCounted,
        watchUploadsSince,
      });
    }
  }

  let days: readonly string[];
  if (onlyDay === undefined) {
    const listed = await listTestEngineDays();
    days = listed.days;
  } else {
    days = [onlyDay];
  }
  const { daysRecounted } = await compareDays(days, {
    pauseSeconds,
    recountDifferingDays,
    watchUploadsSince,
  });
  return { runsCounted, daysCompared: days.length, daysRecounted };
}
