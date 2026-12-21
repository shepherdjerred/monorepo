import { readScheduledExecution } from "./schedules/execution.ts";
import {
  TypedSearchAttributes,
  defineSearchAttributeKey,
} from "@temporalio/common";
import { WorkflowNotFoundError } from "@temporalio/client";
import { describe, expect, test, vi } from "vitest";
import {
  inspectScheduleHealth,
  listCompletedScheduleActions,
  type ScheduleHealthReader,
  type ScheduleExecutionObservation,
} from "./temporal-schedules-client.ts";
import { scheduleOutcome } from "./temporal-schedules.ts";

const now = new Date("2026-10-01T12:00:00Z");
const recent = {
  type: "startWorkflow" as const,
  workflow: { workflowId: "recent", firstExecutionRunId: "first-recent" },
};
const older = {
  type: "startWorkflow" as const,
  workflow: { workflowId: "older", firstExecutionRunId: "first-older" },
};

function describeRun(
  runId: string,
  firstRunId: string,
  name: "RUNNING" | "FAILED" | "COMPLETED" | "CONTINUED_AS_NEW",
) {
  return {
    runId,
    raw: { workflowExecutionInfo: { firstRunId } },
    status: { name },
    closeTime: now,
  };
}

describe("Historical Temporal schedule run chains", () => {
  test("ignores a reused workflow ID and follows the original retry and Continue-As-New", async () => {
    const describeExecution = vi.fn(async (runId?: string) => {
      if (runId === undefined) return describeRun("other", "other", "RUNNING");
      if (runId === "first") return describeRun("first", "first", "FAILED");
      if (runId === "retry")
        return describeRun("retry", "first", "CONTINUED_AS_NEW");
      return describeRun("continued", "first", "COMPLETED");
    });
    const close = vi
      .fn()
      .mockResolvedValueOnce({
        workflowExecutionFailedEventAttributes: { newExecutionRunId: "retry" },
      })
      .mockResolvedValueOnce({
        workflowExecutionContinuedAsNewEventAttributes: {
          newExecutionRunId: "continued",
        },
      })
      .mockResolvedValueOnce({ workflowExecutionCompletedEventAttributes: {} });

    await expect(
      readScheduledExecution("reused", "first", describeExecution, close),
    ).resolves.toEqual({ status: "COMPLETED", closedAt: now.toISOString() });
    expect(describeExecution.mock.calls).toEqual([
      [],
      ["first"],
      ["retry"],
      ["continued"],
    ]);
    expect(close).toHaveBeenCalledTimes(3);
  });

  test("classifies an expired original run as missing", async () => {
    const describeExecution = vi.fn(async (runId?: string) => {
      if (runId !== undefined)
        throw new WorkflowNotFoundError("expired", "reused", runId);
      return describeRun("other", "other", "RUNNING");
    });
    const close = vi.fn();
    await expect(
      readScheduledExecution("reused", "first", describeExecution, close),
    ).resolves.toEqual({ status: "MISSING" });
    expect(close).not.toHaveBeenCalled();
  });
});

function reader(status: ScheduleExecutionObservation["status"]): {
  client: ScheduleHealthReader;
  reads: string[];
} {
  const reads: string[] = [];
  const client: ScheduleHealthReader = {
    withReadScope: (_scope, operation) => operation(),
    list: () =>
      (async function* () {
        yield { scheduleId: "backup" };
      })(),
    describeSchedule: () =>
      Promise.resolve({
        action: {
          type: "startWorkflow",
          workflowType: "runBackup",
          taskQueue: "infra",
          workflowId: "backup",
        },
        state: { paused: false },
        info: {
          recentActions: [{ scheduledAt: now, takenAt: now, action: recent }],
          nextActionTimes: [now],
          numActionsTaken: 20,
          numActionsMissedCatchupWindow: 0,
          numActionsSkippedOverlap: 0,
          createdAt: now,
          lastUpdatedAt: undefined,
          runningActions: [recent, older],
        },
      }),
    describeExecution: (id, first) => {
      reads.push(`${id}:${first}`);
      return Promise.resolve({
        status: id === "recent" ? "COMPLETED" : status,
      });
    },
    listCompletedActions: () =>
      Promise.resolve([
        {
          scheduleId: "backup",
          scheduledAt: new Date(now.getTime() - 60 * 60 * 1000).toISOString(),
          workflowId: "older-completed",
        },
      ]),
  };
  return { client, reads };
}

describe("Temporal Schedule SDK read budget", () => {
  test("direct audit callers bound schedule and nested execution reads to eight", async () => {
    const { client } = reader("COMPLETED");
    let active = 0;
    let maximum = 0;
    const observeRead = async () => {
      active += 1;
      maximum = Math.max(maximum, active);
      await Promise.resolve();
      active -= 1;
    };
    client.list = async function* () {
      for (let index = 0; index < 32; index += 1) {
        yield { scheduleId: `schedule-${String(index)}` };
      }
    };
    const describeSchedule = client.describeSchedule;
    client.describeSchedule = async (scheduleId) => {
      await observeRead();
      const description = await describeSchedule(scheduleId);
      return {
        ...description,
        info: {
          ...description.info,
          runningActions: [],
          recentActions: Array.from({ length: 12 }, (_, index) => ({
            scheduledAt: now,
            takenAt: now,
            action: {
              ...recent,
              workflow: {
                workflowId: `${scheduleId}-${String(index)}`,
                firstExecutionRunId: `first-${scheduleId}-${String(index)}`,
              },
            },
          })),
        },
      };
    };
    client.describeExecution = async () => {
      await observeRead();
      return { status: "COMPLETED" };
    };
    const observations = await inspectScheduleHealth(client, "prod", now);
    expect(observations).toHaveLength(32);
    expect(observations.every((entry) => entry.actions.length === 12)).toBe(
      true,
    );
    expect(maximum).toBe(8);
  });
});

describe("Temporal Schedule SDK boundary", () => {
  test("describes executions and rejects stale cached running state", async () => {
    const { client, reads } = reader("COMPLETED");
    const result = await inspectScheduleHealth(client, "prod", now);
    expect(result[0]).toMatchObject({
      running: false,
      actions: [{ status: "COMPLETED", scheduledAt: now.toISOString() }],
      completedActions: [
        {
          scheduledAt: new Date(now.getTime() - 60 * 60 * 1000).toISOString(),
          workflowId: "older-completed",
        },
      ],
    });
    expect(reads).toEqual(["recent:first-recent", "older:first-older"]);
  });
  test("an older running action outside the recent-action ring prevents Idle", async () => {
    const observations = await inspectScheduleHealth(
      reader("RUNNING").client,
      "prod",
      now,
    );
    expect(observations[0]?.running).toBe(true);
  });
  test("missing cached running evidence is unknown rather than Idle", async () => {
    const observations = await inspectScheduleHealth(
      reader("MISSING").client,
      "prod",
      now,
    );
    expect(observations[0]?.running).toBeNull();
  });
  test("other execution API failures fail the isolated Temporal source", async () => {
    const { client } = reader("COMPLETED");
    client.describeExecution = () =>
      Promise.reject(new Error("permission denied"));
    await expect(inspectScheduleHealth(client, "prod", now)).rejects.toThrow(
      "permission denied",
    );
  });
  test("schedule query failures identify the namespace and schedule and retain the cause", async () => {
    const { client } = reader("COMPLETED");
    const error = new Error("no poller seen for task queue recently");
    client.describeSchedule = () => Promise.reject(error);
    await expect(
      inspectScheduleHealth(client, "beta", now),
    ).rejects.toMatchObject({
      message:
        "Temporal schedule beta/backup: no poller seen for task queue recently",
      cause: error,
    });
  });
  test("lists successful schedule executions by durable schedule and scheduled time", async () => {
    const scheduledAt = new Date(now.getTime() - 60 * 60 * 1000);
    const list = vi.fn(() =>
      (async function* () {
        yield {
          workflowId: "backup-older-action",
          closeTime: scheduledAt,
          typedSearchAttributes: new TypedSearchAttributes([
            {
              key: defineSearchAttributeKey("TemporalScheduledById", "KEYWORD"),
              value: "backup",
            },
            {
              key: defineSearchAttributeKey(
                "TemporalScheduledStartTime",
                "DATETIME",
              ),
              value: scheduledAt,
            },
          ]),
        };
      })(),
    );
    const result = await listCompletedScheduleActions(
      list,
      new Date(now.getTime() - 24 * 60 * 60 * 1000),
    );
    expect(list).toHaveBeenCalledWith({
      pageSize: 1000,
      query:
        'TemporalScheduledById IS NOT NULL AND TemporalScheduledStartTime > "2026-09-30T12:00:00.000Z" AND ExecutionStatus = "Completed"',
    });
    expect(result).toEqual([
      {
        scheduleId: "backup",
        scheduledAt: scheduledAt.toISOString(),
        workflowId: "backup-older-action",
        closedAt: scheduledAt.toISOString(),
      },
    ]);
  });
  test("one namespace scan groups completions and deduplicates execution reads", async () => {
    const { client, reads } = reader("COMPLETED");
    client.list = async function* () {
      yield { scheduleId: "backup" };
      yield { scheduleId: "other" };
    };
    const scan = vi.fn(client.listCompletedActions);
    client.listCompletedActions = scan;
    const result = await inspectScheduleHealth(client, "prod", now);
    expect(scan).toHaveBeenCalledExactlyOnceWith(
      new Date("2026-09-30T12:00:00Z"),
    );
    expect(
      result.map((entry) => [entry.scheduleId, entry.completedActions.length]),
    ).toEqual([
      ["backup", 1],
      ["other", 0],
    ]);
    expect(reads).toEqual(["recent:first-recent", "older:first-older"]);
  });
});

describe("Temporal schedule completion evidence", () => {
  test("snapshots check visibility only for schedules with no observed actions", async () => {
    const { client } = reader("COMPLETED");
    client.list = async function* () {
      for (const scheduleId of ["backup", "recreated", "new"])
        yield { scheduleId };
    };
    const describeSchedule = client.describeSchedule;
    client.describeSchedule = async (id) => {
      const description = await describeSchedule(id);
      if (id === "backup") return description;
      return {
        ...description,
        info: {
          ...description.info,
          numActionsTaken: 0,
          recentActions: [],
          runningActions: [],
        },
      };
    };
    const previousRun = {
      scheduleId: "recreated",
      workflowId: "old-run",
      scheduledAt: now.toISOString(),
    };
    const scan = vi.fn<ScheduleHealthReader["listCompletedActions"]>(
      (_since, id) => Promise.resolve(id === "new" ? [] : [previousRun]),
    );
    client.listCompletedActions = scan;
    const results = await inspectScheduleHealth(client, "prod", now, {
      purpose: "snapshot",
    });
    expect(scan.mock.calls).toHaveLength(2);
    expect(scan.mock.calls.map(([, id]) => id)).toEqual(
      expect.arrayContaining(["recreated", "new"]),
    );
    const outcomes = results.map((entry) => [
      entry.scheduleId,
      scheduleOutcome(entry, now).unknown,
    ]);
    expect(outcomes).toEqual([
      ["backup", false],
      ["recreated", true],
      ["new", false],
    ]);
    const audit = await inspectScheduleHealth(client, "prod", now);
    expect(
      audit.map((entry) => [
        entry.scheduleId,
        scheduleOutcome(entry, now).unknown,
      ]),
    ).toEqual(outcomes);
  });
  test("a single-schedule visibility probe consumes at most one row", async () => {
    const list = vi.fn(() =>
      (async function* () {
        yield {
          workflowId: "previous-incarnation",
          typedSearchAttributes: new TypedSearchAttributes([
            {
              key: defineSearchAttributeKey("TemporalScheduledById", "KEYWORD"),
              value: "backup",
            },
            {
              key: defineSearchAttributeKey(
                "TemporalScheduledStartTime",
                "DATETIME",
              ),
              value: now,
            },
          ]),
        };
        throw new Error("unneeded second page");
      })(),
    );
    expect(
      await listCompletedScheduleActions(list, now, "backup"),
    ).toHaveLength(1);
    expect(list).toHaveBeenCalledWith({
      query:
        'TemporalScheduledById = "backup" AND TemporalScheduledStartTime > "2026-10-01T12:00:00.000Z" AND ExecutionStatus = "Completed"',
      pageSize: 1,
    });
  });
  test("namespace scans consume every page and reject missing schedule attributes", async () => {
    const list = vi.fn(() =>
      (async function* () {
        for (let page = 0; page < 2; page += 1) {
          await Promise.resolve();
          yield {
            workflowId: `workflow-${String(page)}`,
            closeTime: now,
            typedSearchAttributes: new TypedSearchAttributes([
              {
                key: defineSearchAttributeKey(
                  "TemporalScheduledById",
                  "KEYWORD",
                ),
                value: `schedule-${String(page)}`,
              },
              {
                key: defineSearchAttributeKey(
                  "TemporalScheduledStartTime",
                  "DATETIME",
                ),
                value: now,
              },
            ]),
          };
        }
      })(),
    );
    expect(await listCompletedScheduleActions(list, now)).toHaveLength(2);
    await expect(
      listCompletedScheduleActions(
        () =>
          (async function* () {
            yield {
              workflowId: "malformed",
              typedSearchAttributes: new TypedSearchAttributes(),
            };
          })(),
        now,
      ),
    ).rejects.toThrow("missing schedule identity or scheduled time");
  });
});
