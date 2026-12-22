import { describe, expect, it, vi } from "vitest";
import { temporal } from "@temporalio/proto";
import {
  workflowExecutionKey,
  type WorkflowTaskFailureCheckpoint,
} from "./workflow-failure-watch-checkpoint.ts";
import { extractWorkflowTaskFailureFromHistory } from "./workflow-task-failure-history.ts";
import type { WorkflowTaskFailureReport } from "./workflow-task-failure-batch.ts";
import {
  MAX_RUNNING_WORKFLOW_TASK_INSPECTIONS,
  pollWorkflowTaskFailuresOnce,
  workflowTaskFailureEventId,
} from "./workflow-task-failures.ts";
import {
  capturingPoster,
  dayTime,
  fakeClient,
  LOOKBACK_MS,
  NOW,
  rejectWithApplicationFailure,
  TTL_MS,
  type ExecutionInfo,
} from "./workflow-failure-watch-test-fixtures.ts";
import { pollWorkflowFailuresOnce } from "./workflow-failure-watch.ts";
import type { WorkflowVisibilityClient } from "#shared/infra/workflow-visibility-client.ts";

function runningExecutions(
  count: number,
  options: {
    startTime?: (index: number) => Date;
    historyLength?: number;
    taskQueue?: string;
    type?: string;
  } = {},
): (ExecutionInfo & { historyLength?: number })[] {
  const {
    startTime = (index) => new Date(NOW.getTime() - index * 1000),
    historyLength,
    taskQueue = "monorepo-workflows",
    type = "agentTaskWorkflow",
  } = options;
  return Array.from({ length: count }, (_, index) => ({
    workflowId: `wf-run-${String(index)}`,
    runId: `run-${String(index).padStart(3, "0")}`,
    type,
    taskQueue,
    startTime: startTime(index),
    status: { name: "RUNNING" },
    ...(historyLength === undefined ? {} : { historyLength }),
  }));
}

function fakeRunningClient(
  executions: (ExecutionInfo & { historyLength?: number })[],
  histories: Record<string, unknown>,
  onFetchHistory?: (workflowId: string, runId: string) => void,
): WorkflowVisibilityClient {
  const base = fakeClient(executions, {}, histories);
  return {
    workflow: {
      list(options) {
        return {
          [Symbol.asyncIterator]() {
            const inner = base.workflow.list(options)[Symbol.asyncIterator]();
            let index = 0;
            return {
              async next() {
                const res = await inner.next();
                if (res.done === true) return res;
                const extra = executions[index];
                index += 1;
                return {
                  done: false as const,
                  value: {
                    ...res.value,
                    ...(extra?.historyLength === undefined
                      ? {}
                      : { historyLength: extra.historyLength }),
                  },
                };
              },
            };
          },
        };
      },
      getHandle(workflowId: string, runId: string) {
        const handle = base.workflow.getHandle(workflowId, runId);
        return {
          result: handle.result,
          fetchHistory: () => {
            onFetchHistory?.(workflowId, runId);
            return handle.fetchHistory();
          },
        };
      },
    },
  };
}

describe("extractWorkflowTaskFailureFromHistory", () => {
  it("extracts numeric and string WorkflowTaskFailed causes and ignores benign concurrency resets", () => {
    expect(
      extractWorkflowTaskFailureFromHistory({
        events: [
          {
            eventType:
              temporal.api.enums.v1.EventType.EVENT_TYPE_WORKFLOW_TASK_FAILED,
            workflowTaskFailedEventAttributes: {
              cause:
                temporal.api.enums.v1.WorkflowTaskFailedCause
                  .WORKFLOW_TASK_FAILED_CAUSE_UNHANDLED_COMMAND,
            },
          },
          {
            event_type: "EVENT_TYPE_WORKFLOW_TASK_FAILED",
            workflow_task_failed_event_attributes: {
              cause:
                temporal.api.enums.v1.WorkflowTaskFailedCause
                  .WORKFLOW_TASK_FAILED_CAUSE_RESET_STICKY_TASK_QUEUE,
            },
          },
        ],
      }),
    ).toBeUndefined();

    expect(
      extractWorkflowTaskFailureFromHistory({
        events: [
          {
            eventType: 9,
            workflowTaskFailedEventAttributes: {
              cause: 14,
              failure: { message: "secret internal details" },
            },
          },
          {
            eventType: 9,
            workflowTaskFailedEventAttributes: {
              cause: 24,
            },
          },
        ],
      }),
    ).toBe("WORKFLOW_TASK_FAILED_CAUSE_NON_DETERMINISTIC_ERROR");
  });

  it("ignores sticky ScheduleToStart task timeouts and reports StartToClose task timeouts", () => {
    expect(
      extractWorkflowTaskFailureFromHistory({
        events: [
          {
            eventType: 8,
            workflowTaskTimedOutEventAttributes: {
              timeoutType:
                temporal.api.enums.v1.TimeoutType
                  .TIMEOUT_TYPE_SCHEDULE_TO_START,
            },
          },
        ],
      }),
    ).toBeUndefined();

    expect(
      extractWorkflowTaskFailureFromHistory({
        events: [
          {
            eventType: 8,
            workflowTaskTimedOutEventAttributes: {
              timeoutType:
                temporal.api.enums.v1.TimeoutType.TIMEOUT_TYPE_START_TO_CLOSE,
            },
          },
        ],
      }),
    ).toBe("WORKFLOW_TASK_TIMED_OUT_START_TO_CLOSE");
  });

  it("clears recovered workflow task failures once a subsequent WorkflowTaskCompleted event occurs", () => {
    expect(
      extractWorkflowTaskFailureFromHistory({
        events: [
          {
            eventType: 8,
            workflowTaskTimedOutEventAttributes: {
              timeoutType:
                temporal.api.enums.v1.TimeoutType.TIMEOUT_TYPE_START_TO_CLOSE,
            },
          },
          {
            eventType:
              temporal.api.enums.v1.EventType
                .EVENT_TYPE_WORKFLOW_TASK_COMPLETED,
          },
        ],
      }),
    ).toBeUndefined();

    expect(
      extractWorkflowTaskFailureFromHistory({
        events: [
          {
            eventType: 9,
            workflowTaskFailedEventAttributes: { cause: 14 },
          },
          {
            event_type: "EVENT_TYPE_WORKFLOW_TASK_COMPLETED",
          },
        ],
      }),
    ).toBeUndefined();

    expect(
      extractWorkflowTaskFailureFromHistory({
        events: [
          {
            eventType: 8,
            workflowTaskTimedOutEventAttributes: {
              timeoutType:
                temporal.api.enums.v1.TimeoutType.TIMEOUT_TYPE_START_TO_CLOSE,
            },
          },
          {
            eventType: 7,
          },
          {
            eventType: 9,
            workflowTaskFailedEventAttributes: { cause: 24 },
          },
        ],
      }),
    ).toBe("WORKFLOW_TASK_FAILED_CAUSE_NON_DETERMINISTIC_ERROR");
  });
});

describe("pollWorkflowTaskFailuresOnce", () => {
  it("reports one deduplicated event per failing Running execution even when Visibility reports zero historyLength", async () => {
    const executions = [
      {
        workflowId: "wf-failing",
        runId: "run-fail-1",
        type: "agentTaskWorkflow",
        taskQueue: "monorepo-workflows",
        startTime: dayTime("17:50"),
        historyLength: 0,
        status: { name: "RUNNING" },
      },
      {
        workflowId: "wf-healthy",
        runId: "run-ok-1",
        type: "syncGolinks",
        taskQueue: "monorepo-workflows",
        startTime: dayTime("17:49"),
        historyLength: 0,
        status: { name: "RUNNING" },
      },
      {
        workflowId: "wf-recovered",
        runId: "run-recovered-1",
        type: "reconcileClimate",
        taskQueue: "monorepo-workflows",
        startTime: dayTime("17:48:30"),
        historyLength: 0,
        status: { name: "RUNNING" },
      },
      {
        workflowId: "wf-closed",
        runId: "run-closed-1",
        type: "syncGolinks",
        taskQueue: "monorepo-workflows",
        startTime: dayTime("17:48"),
        status: { name: "FAILED" },
      },
    ];
    const fetched: string[] = [];
    const client = fakeRunningClient(
      executions,
      {
        "wf-failing/run-fail-1": {
          events: [
            {
              eventType: 9,
              workflowTaskFailedEventAttributes: { cause: 14 },
            },
            {
              eventType: 9,
              workflowTaskFailedEventAttributes: { cause: 14 },
            },
          ],
        },
        "wf-recovered/run-recovered-1": {
          events: [
            {
              eventType: 8,
              workflowTaskTimedOutEventAttributes: {
                timeoutType:
                  temporal.api.enums.v1.TimeoutType.TIMEOUT_TYPE_START_TO_CLOSE,
              },
            },
            { eventType: 7 },
          ],
        },
      },
      (workflowId, runId) => fetched.push(`${workflowId}/${runId}`),
    );
    const reports: WorkflowTaskFailureReport[] = [];

    const result = await pollWorkflowTaskFailuresOnce(
      client,
      (failure) => reports.push(failure),
      { namespace: "prod" },
    );

    expect(result).toEqual({
      scanned: 3,
      inspected: 3,
      reported: 1,
      errored: 0,
      truncated: false,
    });
    expect(fetched).toEqual([
      "wf-failing/run-fail-1",
      "wf-healthy/run-ok-1",
      "wf-recovered/run-recovered-1",
    ]);
    expect(reports).toEqual([
      {
        temporalNamespace: "prod",
        workflowId: "wf-failing",
        runId: "run-fail-1",
        workflowType: "agentTaskWorkflow",
        taskQueue: "monorepo-workflows",
        cause: "WORKFLOW_TASK_FAILED_CAUSE_WORKFLOW_WORKER_UNHANDLED_FAILURE",
      },
    ]);
    expect(workflowTaskFailureEventId("prod", "wf-failing", "run-fail-1")).toBe(
      workflowTaskFailureEventId("prod", "wf-failing", "run-fail-1"),
    );
    expect(
      workflowTaskFailureEventId("prod", "wf-failing", "run-fail-1"),
    ).not.toBe(workflowTaskFailureEventId("beta", "wf-failing", "run-fail-1"));
  });

  it("enforces strict per-run inspection bounds and rotates cursor across truncated scheduled polls", async () => {
    const executions = runningExecutions(
      MAX_RUNNING_WORKFLOW_TASK_INSPECTIONS + 25,
    );
    const fetched: string[] = [];
    const client = fakeRunningClient(
      executions,
      {
        "wf-run-115/run-115": {
          events: [
            {
              eventType: 9,
              workflowTaskFailedEventAttributes: { cause: 24 },
            },
          ],
        },
      },
      (workflowId) => fetched.push(workflowId),
    );

    const first = await pollWorkflowTaskFailuresOnce(client, vi.fn(), {
      namespace: "prod",
    });

    expect(first).toEqual({
      scanned: MAX_RUNNING_WORKFLOW_TASK_INSPECTIONS + 1,
      inspected: MAX_RUNNING_WORKFLOW_TASK_INSPECTIONS,
      reported: 0,
      errored: 0,
      truncated: true,
      nextCursor: {
        startTime:
          executions[MAX_RUNNING_WORKFLOW_TASK_INSPECTIONS - 1]?.startTime,
        workflowId: "wf-run-99",
        runId: "run-099",
        processedExecutionKeys: [workflowExecutionKey("wf-run-99", "run-099")],
      },
    });
    expect(fetched).toHaveLength(MAX_RUNNING_WORKFLOW_TASK_INSPECTIONS);

    const reports: WorkflowTaskFailureReport[] = [];
    const second = await pollWorkflowTaskFailuresOnce(
      client,
      (failure) => reports.push(failure),
      {
        namespace: "prod",
        checkpoint: {
          inspectedExecutions: 0,
          reportedFailures: 0,
          ...(first.nextCursor === undefined
            ? {}
            : { cursor: first.nextCursor }),
        },
      },
    );

    expect(second).toEqual({
      scanned: MAX_RUNNING_WORKFLOW_TASK_INSPECTIONS + 25,
      inspected: 25,
      reported: 1,
      errored: 0,
      truncated: false,
    });
    expect(reports.map((report) => report.workflowId)).toEqual(["wf-run-115"]);
  });
});

describe("pollWorkflowTaskFailuresOnce cursor recovery", () => {
  it("resumes from a same-millisecond cursor checkpoint across retries without re-inspecting completed cohorts", async () => {
    const sharedStart = dayTime("17:40");
    const executions = runningExecutions(30, {
      startTime: () => sharedStart,
    });
    const checkpoint: WorkflowTaskFailureCheckpoint = {
      inspectedExecutions: 16,
      reportedFailures: 1,
      cursor: {
        startTime: sharedStart,
        workflowId: executions[15]?.workflowId ?? "",
        runId: executions[15]?.runId ?? "",
        processedExecutionKeys: executions
          .slice(0, 16)
          .map((execution) =>
            workflowExecutionKey(execution.workflowId, execution.runId),
          ),
      },
    };
    const fetched: string[] = [];
    const checkpoints: WorkflowTaskFailureCheckpoint[] = [];
    const client = fakeRunningClient(
      executions,
      {
        "wf-run-20/run-020": {
          events: [
            {
              eventType: 9,
              workflowTaskFailedEventAttributes: { cause: 24 },
            },
          ],
        },
      },
      (workflowId) => fetched.push(workflowId),
    );
    const reports: WorkflowTaskFailureReport[] = [];

    const result = await pollWorkflowTaskFailuresOnce(
      client,
      (failure) => reports.push(failure),
      {
        namespace: "beta",
        checkpoint,
        onCheckpoint: (next) => checkpoints.push(next),
      },
    );

    expect(result).toEqual({
      scanned: 30,
      inspected: 14,
      reported: 1,
      errored: 0,
      truncated: false,
    });
    expect(fetched).toHaveLength(14);
    expect(fetched[0]).toBe("wf-run-16");
    expect(reports).toHaveLength(1);
    expect(reports[0]?.workflowId).toBe("wf-run-20");
    expect(checkpoints.at(-1)?.inspectedExecutions).toBe(30);
    expect(checkpoints.at(-1)?.reportedFailures).toBe(2);
    expect(checkpoints.at(-1)?.cursor?.processedExecutionKeys).toHaveLength(30);
  });
});

describe("pollWorkflowTaskFailuresOnce error handling", () => {
  it("blocks cursor advancement on failed history fetches and throws on systematic failures", async () => {
    const executions = runningExecutions(2);
    const client = fakeRunningClient(executions, {
      "wf-run-1/run-001": {
        events: [
          {
            eventType: 9,
            workflowTaskFailedEventAttributes: { cause: 14 },
          },
        ],
      },
    });
    const originalGetHandle = client.workflow.getHandle;
    client.workflow.getHandle = (workflowId, runId) => {
      const handle = originalGetHandle(workflowId, runId);
      if (workflowId === "wf-run-0") {
        return {
          result: handle.result,
          fetchHistory: () => Promise.reject(new Error("gRPC unavailable")),
        };
      }
      return handle;
    };
    const checkpoints: WorkflowTaskFailureCheckpoint[] = [];
    const reports: WorkflowTaskFailureReport[] = [];

    const partial = await pollWorkflowTaskFailuresOnce(
      client,
      (failure) => reports.push(failure),
      {
        onCheckpoint: (next) => checkpoints.push(next),
      },
    );

    expect(partial).toEqual({
      scanned: 2,
      inspected: 2,
      reported: 1,
      errored: 1,
      truncated: false,
    });
    expect(checkpoints.at(-1)?.cursor).toBeUndefined();

    const allFailing = fakeRunningClient(runningExecutions(1), {});
    allFailing.workflow.getHandle = () => ({
      result: () => Promise.resolve(undefined),
      fetchHistory: () =>
        new Promise<never>(() => {
          // Deliberately never resolves so the RPC timeout fires.
        }),
    });
    await expect(
      pollWorkflowTaskFailuresOnce(allFailing, vi.fn(), {
        rpcTimeoutMs: 10,
      }),
    ).rejects.toThrow(/systematic failure/);
  });

  it("also emits Workflow Task failure reports when terminal TIMED_OUT history inspection finds one", async () => {
    const client = fakeClient(
      [
        {
          workflowId: "wf-timed-out",
          runId: "run-to-1",
          type: "agentTaskWorkflow",
          taskQueue: "monorepo-workflows",
          closeTime: dayTime("17:50"),
          status: { name: "TIMED_OUT" },
        },
      ],
      { "wf-timed-out/run-to-1": rejectWithApplicationFailure("timed out") },
      {
        "wf-timed-out/run-to-1": {
          events: [
            {
              eventType: "EVENT_TYPE_WORKFLOW_TASK_TIMED_OUT",
              workflowTaskTimedOutEventAttributes: {
                timeoutType: "TIMEOUT_TYPE_START_TO_CLOSE",
              },
            },
          ],
        },
      },
    );
    const { poster } = capturingPoster();
    const reports: WorkflowTaskFailureReport[] = [];

    const result = await pollWorkflowFailuresOnce(client, poster, {
      namespace: "prod",
      now: NOW,
      lookbackMs: LOOKBACK_MS,
      ttlMs: TTL_MS,
      onWorkflowTaskFailure: (failure) => reports.push(failure),
    });

    expect(result).toEqual({
      scanned: 1,
      alerted: 1,
      errored: 0,
      overflowed: false,
    });
    expect(reports).toEqual([
      {
        temporalNamespace: "prod",
        workflowId: "wf-timed-out",
        runId: "run-to-1",
        workflowType: "agentTaskWorkflow",
        taskQueue: "monorepo-workflows",
        cause: "WORKFLOW_TASK_TIMED_OUT_START_TO_CLOSE",
      },
    ]);
  });
});
