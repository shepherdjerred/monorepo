import { beforeEach, expect, test, vi } from "vitest";
import { WorkflowFailedError } from "@temporalio/client";
import {
  ActivityFailure,
  ApplicationFailure,
  ChildWorkflowFailure,
  RetryState,
  TimeoutFailure,
  TimeoutType,
} from "@temporalio/common";
import {
  capturingPoster,
  dayTime,
  fakeClient,
  LOOKBACK_MS,
  NOW,
  TTL_MS,
} from "./workflow-failure-watch-test-fixtures.ts";
import { pollWorkflowFailuresOnce } from "./workflow-failure-watch.ts";

const captureException = vi.hoisted(() => vi.fn());
vi.mock("@sentry/bun", () => ({ captureException }));
import { createWorkflowFailureReporter } from "./workflow-failure-report.ts";

beforeEach(() => captureException.mockReset());

const activityFailure = (cause: Error) =>
  new ActivityFailure(
    "Activity task failed",
    "syncData",
    "1",
    RetryState.MAXIMUM_ATTEMPTS_REACHED,
    "worker",
    cause,
  );

/** Poll one closed run through the real watcher and return what it reported. */
async function reportsFor(
  cause: Error,
  closed: "17:30" | "12:00" = "17:30",
  status: "FAILED" | "TIMED_OUT" = "FAILED",
) {
  const client = fakeClient(
    [
      {
        workflowId: "sync-workflow",
        runId: "run-1",
        type: "syncWorkflow",
        taskQueue: "monorepo-workflows",
        closeTime: dayTime(closed),
        status: { name: status },
      },
    ],
    {
      "sync-workflow/run-1": () =>
        Promise.reject(
          new WorkflowFailedError(
            "Workflow execution failed",
            cause,
            RetryState.NON_RETRYABLE_FAILURE,
          ),
        ),
    },
  );
  await pollWorkflowFailuresOnce(client, capturingPoster().poster, {
    now: NOW,
    lookbackMs: LOOKBACK_MS,
    ttlMs: TTL_MS,
    onWorkflowFailure: createWorkflowFailureReporter(NOW),
  });
  return captureException.mock.calls;
}

test("a run that failed in its own code is reported with its cause", async () => {
  const cause = ApplicationFailure.nonRetryable("No stage for #42", "BadStage");
  const [report, ...others] = await reportsFor(cause);
  expect(others).toEqual([]);
  expect(report?.[0]).toMatchObject({
    name: "WorkflowRunFailure",
    message: "syncWorkflow failed",
    cause,
  });
  expect(report?.[1]).toMatchObject({
    event_id: expect.stringMatching(/^[0-9a-f]{32}$/u),
    captureContext: {
      tags: {
        operation: "syncWorkflow",
        temporalNamespace: "prod",
        workflowId: "sync-workflow",
        runId: "run-1",
        failureType: "BadStage",
      },
    },
  });
});

test("the next poll sends the same event ID", async () => {
  const cause = ApplicationFailure.nonRetryable("No stage", "BadStage");
  await reportsFor(cause);
  const reports = await reportsFor(cause);
  expect(reports).toHaveLength(2);
  expect(reports[0]?.[1].event_id).toBe(reports[1]?.[1].event_id);
});

test("a timed-out run and a timed-out Activity are reported", async () => {
  const timeout = new TimeoutFailure(
    "activity StartToClose timeout",
    undefined,
    TimeoutType.START_TO_CLOSE,
  );
  await reportsFor(activityFailure(timeout));
  await reportsFor(timeout, "17:30", "TIMED_OUT");
  expect(
    captureException.mock.calls.map(([error]) => String(error.message)),
  ).toEqual(["syncWorkflow failed", "syncWorkflow timed out"]);
});

test.each([
  [
    "an Activity that threw",
    activityFailure(ApplicationFailure.create({ message: "disk full" })),
  ],
  [
    "a failed child Workflow",
    new ChildWorkflowFailure(
      "prod",
      { workflowId: "child", runId: "run-2" },
      "childWorkflow",
      RetryState.NON_RETRYABLE_FAILURE,
      ApplicationFailure.create({ message: "disk full" }),
    ),
  ],
])("%s is left to its own report", async (_name, cause) => {
  expect(await reportsFor(cause)).toEqual([]);
});

test("a run that closed long ago is not sent again", async () => {
  const cause = ApplicationFailure.nonRetryable("No stage", "BadStage");
  expect(await reportsFor(cause, "12:00")).toEqual([]);
});
