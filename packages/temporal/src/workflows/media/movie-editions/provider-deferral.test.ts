import { Context } from "@temporalio/activity";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { expect, test } from "vitest";
import { drainMediaWorkflowTestWorkers } from "#activities/media/testing/workflow-workers.ts";
import { createWorkflowTestWorker } from "#workflows/test-support.ts";
import { assertScopedMovieActivityBudgets } from "#activities/media/testing/history.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const current = new URL("acquisition.ts", import.meta.url).pathname;
const retained = new URL(
  "acquisition-before-preparation.fixture.ts",
  import.meta.url,
).pathname;
const beforeProgress = new URL(
  "acquisition-before-provider-progress.fixture.ts",
  import.meta.url,
).pathname;

function currentExecution() {
  const execution = Context.current().info.workflowExecution;
  if (execution === undefined)
    throw new Error("Workflow Activity omitted its execution identity");
  return execution;
}

async function run(
  mode: "acquire" | "obsolete" | "empty" | "staggered_empty" | "paged",
  workflowsPath = current,
) {
  const environment = await TestWorkflowEnvironment.createTimeSkipping();
  const mediaId = crypto.randomUUID();
  const input = {
    schemaVersion: 4,
    operationId: crypto.randomUUID(),
    mediaId,
    generation: 1,
    scope: { rootMediaId: mediaId, mediaId, edition: "default" },
  };
  const attemptId = crypto.randomUUID();
  const progress = {
    criteriaDigest: "a".repeat(64),
    completedProviderIds: ["knaben"],
  };
  const checkpoints =
    mode === "paged"
      ? [2, 3].map((round) => ({
          ...progress,
          completedProviderIds: [],
          paging: {
            schemaVersion: 1,
            round,
            exhaustedProviderIds: ["thepiratebay"],
            pages: [{ providerId: "knaben", digest: "b".repeat(64) }],
            listings: [{ digest: "c".repeat(64) }],
          },
        }))
      : [progress];
  const runIds = new Set<string>();
  const childExecutions: { workflowId: string; runId: string }[] = [];
  const finish: unknown[] = [];
  let searches = 0,
    submissions = 0;
  const network = await Worker.create({
    connection: environment.nativeConnection,
    taskQueue: TASK_QUEUES.MEDIA_NETWORK,
    activities: {
      reconcileMovieIntentV4: (raw: unknown) => {
        const resume = checkpoints[searches - 1];
        expect(raw).toEqual(
          resume === undefined || workflowsPath !== current
            ? input
            : { ...input, providerSearchProgress: resume },
        );
        runIds.add(currentExecution().runId);
        searches++;
        const next = checkpoints[searches - 1];
        if (mode !== "empty" && next !== undefined)
          return Promise.resolve({
            status: "waiting",
            attemptId: null,
            reason: "provider_deferred",
            retryAfterSeconds: 30,
            providerSearchProgress: next,
          });
        return Promise.resolve(
          mode === "acquire" || mode === "paged"
            ? { status: "acquire", attemptId, reason: null }
            : {
                status: mode === "obsolete" ? "obsolete" : "waiting",
                attemptId: null,
                reason:
                  mode === "obsolete"
                    ? "intent_changed"
                    : "no_acceptable_release",
              },
        );
      },
      submitMovieTorrentV4: (raw: unknown) => {
        childExecutions.push(currentExecution());
        expect(raw).toEqual({
          schemaVersion: 4,
          operationId: input.operationId,
          attemptId,
          scope: input.scope,
        });
        submissions++;
        return Promise.resolve({
          status: "blocked",
          reason: "download_quota_exhausted",
        });
      },
      finishMediaOperation: (raw: unknown) => {
        finish.push(raw);
        return Promise.resolve();
      },
    },
  });
  const workflow = await createWorkflowTestWorker(environment, workflowsPath);
  const running = network.run();
  try {
    const handle = await environment.client.workflow.start(
      "reconcileMovieEditionV4Workflow",
      {
        workflowId: crypto.randomUUID(),
        taskQueue: TASK_QUEUES.WORKFLOWS,
        args: [input],
      },
    );
    const result: unknown = await workflow.runUntil(handle.result());
    const histories = [];
    for (const runId of runIds) {
      const history = await environment.client.workflow
        .getHandle(handle.workflowId, runId)
        .fetchHistory();
      assertScopedMovieActivityBudgets(history);
      await Worker.runReplayHistory(
        { workflowBundle: await workflowBundleFor(current) },
        history,
      );
      histories.push(history);
    }
    for (const execution of childExecutions) {
      const history = await environment.client.workflow
        .getHandle(execution.workflowId, execution.runId)
        .fetchHistory();
      assertScopedMovieActivityBudgets(history);
      await Worker.runReplayHistory(
        { workflowBundle: await workflowBundleFor(current) },
        history,
      );
    }
    return { result, input, searches, submissions, finish, histories };
  } finally {
    await drainMediaWorkflowTestWorkers(environment, [
      { worker: network, running },
    ]);
  }
}

test("paged checkpoints survive two continuations and all recorded runs replay with one acquisition child", async () => {
  const result = await run("paged");
  expect(result.searches).toBe(3);
  expect(result.submissions).toBe(1);
  expect(result.histories).toHaveLength(3);
  expect(
    result.histories
      .flatMap((history) => history.events ?? [])
      .filter(
        (event) => event.startChildWorkflowExecutionInitiatedEventAttributes,
      ),
  ).toHaveLength(1);
}, 60_000);

test("local admission waits durably then continues the same operation into one child without retrying terminal quota", async () => {
  const result = await run("acquire");
  expect(result.result).toEqual({
    status: "blocked",
    reason: "download_quota_exhausted",
  });
  expect(result.searches).toBe(2);
  expect(result.submissions).toBe(1);
  expect(result.histories).toHaveLength(2);
  const [deferred, resumed] = result.histories;
  expect(
    deferred?.events
      ?.filter((event) => event.timerStartedEventAttributes)
      .map((event) =>
        Number(
          event.timerStartedEventAttributes?.startToFireTimeout?.seconds?.toString(),
        ),
      ),
  ).toEqual([30]);
  expect(
    deferred?.events?.some(
      (event) => event.workflowExecutionContinuedAsNewEventAttributes != null,
    ),
  ).toBe(true);
  expect(
    deferred?.events?.some(
      (event) =>
        event.startChildWorkflowExecutionInitiatedEventAttributes != null,
    ),
  ).toBe(false);
  expect(
    resumed?.events?.filter(
      (event) => event.startChildWorkflowExecutionInitiatedEventAttributes,
    ),
  ).toHaveLength(1);
  expect(result.finish).toEqual([
    {
      operationId: result.input.operationId,
      status: "reconciling",
      reason: "download_quota_exhausted",
    },
  ]);
}, 60_000);

test("a deferred movie rereads canceled intent and stops without a child or submission", async () => {
  const result = await run("obsolete");
  expect(result.result).toEqual({
    status: "obsolete",
    reason: "intent_changed",
  });
  expect(result.searches).toBe(2);
  expect(result.submissions).toBe(0);
  expect(result.histories).toHaveLength(2);
  expect(
    result.histories.every(
      (history) =>
        !history.events?.some(
          (event) =>
            event.startChildWorkflowExecutionInitiatedEventAttributes != null,
        ),
    ),
  ).toBe(true);
  expect(result.finish).toEqual([
    {
      operationId: result.input.operationId,
      status: "completed",
      reason: "intent_changed",
    },
  ]);
}, 60_000);

test.each([current, retained])(
  "genuine no-results completes once without a deferral timer and its recorded history replays: %s",
  async (workflowsPath) => {
    const result = await run("empty", workflowsPath);
    expect(result.result).toEqual({
      status: "waiting",
      reason: "no_acceptable_release",
    });
    expect(result.searches).toBe(1);
    expect(result.submissions).toBe(0);
    expect(result.histories).toHaveLength(1);
    expect(
      result.histories[0]?.events?.some(
        (event) => event.timerStartedEventAttributes != null,
      ),
    ).toBe(false);
    expect(result.finish).toEqual([
      {
        operationId: result.input.operationId,
        status: "completed",
        reason: "no_acceptable_release",
      },
    ]);
  },
  60_000,
);

test("staggered empty providers carry bounded progress into the next run and terminate without another timer", async () => {
  const result = await run("staggered_empty");
  expect(result.result).toEqual({
    status: "waiting",
    reason: "no_acceptable_release",
  });
  expect(result.searches).toBe(2);
  expect(result.submissions).toBe(0);
  expect(result.histories).toHaveLength(2);
  expect(
    result.histories[1]?.events?.some(
      (event) => event.timerStartedEventAttributes != null,
    ),
  ).toBe(false);
}, 60_000);

test("the pre-progress deferral history keeps its original Activity arguments and replays", async () => {
  const result = await run("acquire", beforeProgress);
  expect(result.searches).toBe(2);
  expect(result.submissions).toBe(1);
  expect(result.histories).toHaveLength(2);
  expect(result.result).toEqual({
    status: "blocked",
    reason: "download_quota_exhausted",
  });
}, 60_000);
