import { describe, expect, test } from "vitest";
import { msToTs } from "@temporalio/common/time";
import { temporalFindings } from "./temporal-health.ts";
import {
  temporalFailureRecovery,
  temporalStallReasons,
  type AuditTemporalExecution,
} from "./temporal-state.ts";
import type { ScheduleHealthObservation } from "#activities/ops/temporal-schedules-client.ts";

const now = new Date("2026-10-09T12:00:00Z");
const old = msToTs(now.getTime() - 7 * 3600 * 1000);
const recent = msToTs(now.getTime() - 60 * 1000);
const running = { name: "RUNNING" as const };
const completed = { name: "COMPLETED" as const };
const failed: AuditTemporalExecution = {
  namespace: "prod",
  workflowId: "scheduled-action-1",
  runId: "failed-run",
  firstRunId: "first-run",
  workflowType: "report",
  scheduleId: "audit",
  startedAt: "2026-10-09T01:00:00Z",
};
const latest: Parameters<typeof temporalFailureRecovery>[1] = {
  status: completed,
  runId: "new-run",
  raw: { workflowExecutionInfo: { firstRunId: "first-run" } },
};
const schedule: ScheduleHealthObservation = {
  namespace: "prod",
  scheduleId: "audit",
  workflowType: "report",
  taskQueue: "reports",
  paused: false,
  observedAt: now.toISOString(),
  running: false,
  completedActions: [],
  actions: [
    {
      scheduledAt: failed.startedAt,
      workflowId: failed.workflowId,
      firstExecutionRunId: "first-run",
      status: "FAILED",
    },
    {
      scheduledAt: "2026-10-09T02:00:00Z",
      workflowId: "scheduled-action-2",
      firstExecutionRunId: "second-run",
      status: "COMPLETED",
    },
  ],
};

describe("Temporal audit progress evidence", () => {
  test("quiet durable workflows and recent heartbeats do not become stalls by age", () => {
    expect(temporalStallReasons({ status: running, raw: {} }, now)).toEqual([]);
    expect(
      temporalStallReasons(
        {
          status: running,
          raw: {
            pendingActivities: [
              {
                activityId: "rebuild",
                scheduledTime: old,
                lastStartedTime: old,
                lastHeartbeatTime: recent,
              },
            ],
          },
        },
        now,
      ),
    ).toEqual([]);
  });
  test("detects an old workflow task retry and a heartbeat that stopped", () => {
    const reasons = temporalStallReasons(
      {
        status: running,
        raw: {
          pendingWorkflowTask: {
            originalScheduledTime: old,
            scheduledTime: recent,
            attempt: 745,
          },
          pendingActivities: [{ activityId: "lake", lastHeartbeatTime: old }],
        },
      },
      now,
    );
    expect(reasons).toHaveLength(2);
    expect(reasons[0]).toContain("attempt 745");
    expect(reasons[1]).toContain("Activity lake");
  });
  test("completed executions observed during the scan are not stalled", () => {
    expect(
      temporalStallReasons(
        {
          status: completed,
          raw: { pendingWorkflowTask: { scheduledTime: old } },
        },
        now,
      ),
    ).toEqual([]);
  });
});

describe("Temporal audit recovery evidence", () => {
  test("fresh routing timestamps do not hide repeated workflow-task failures", () => {
    expect(
      temporalStallReasons(
        {
          status: running,
          raw: {
            pendingWorkflowTask: {
              originalScheduledTime: recent,
              scheduledTime: recent,
              attempt: 748,
            },
          },
        },
        now,
      ),
    ).toEqual(["Workflow task has repeatedly failed (attempt 748)"]);
  });
  test("requires the same run chain for retry recovery", () => {
    expect(temporalFailureRecovery(failed, latest, [], now)).toContain(
      "completed retry",
    );
    expect(
      temporalFailureRecovery(
        failed,
        {
          ...latest,
          raw: { workflowExecutionInfo: { firstRunId: "unrelated" } },
        },
        [],
        now,
      ),
    ).toBeUndefined();
  });
  test("a later completed schedule action resolves historical failures", () => {
    expect(
      temporalFailureRecovery(
        failed,
        { ...latest, status: running },
        [schedule],
        now,
      ),
    ).toContain("completed a later action");
  });
  test("completed actions outside the recent ring recover their schedule-owned failure", () => {
    expect(
      temporalFailureRecovery(
        failed,
        { ...latest, status: running },
        [
          {
            ...schedule,
            actions: [],
            completedActions: [
              {
                scheduledAt: "2026-10-09T02:00:00Z",
                workflowId: "scheduled-action-older-than-ring",
              },
            ],
          },
        ],
        now,
      ),
    ).toContain("scheduled-action-older-than-ring");
  });
  test("completed history from another schedule cannot recover a failure", () => {
    expect(
      temporalFailureRecovery(
        failed,
        { ...latest, status: running },
        [
          {
            ...schedule,
            scheduleId: "unrelated",
            actions: [],
            completedActions: [
              {
                scheduledAt: "2026-10-09T02:00:00Z",
                workflowId: "unrelated-success",
              },
            ],
          },
        ],
        now,
      ),
    ).toBeUndefined();
  });
  test("running or unknown successors do not fabricate recovery", () => {
    const [first] = schedule.actions;
    if (first === undefined) throw new Error("Missing fixture action");
    for (const status of ["RUNNING", "MISSING"] as const) {
      expect(
        temporalFailureRecovery(
          failed,
          { ...latest, status: running },
          [
            {
              ...schedule,
              actions: [
                first,
                {
                  scheduledAt: "2026-10-09T02:00:00Z",
                  workflowId: "next",
                  firstExecutionRunId: "next-run",
                  status,
                },
              ],
            },
          ],
          now,
        ),
      ).toBeUndefined();
    }
  });
  test("keeps recovered failures in the report as informational evidence", () => {
    const findings = temporalFindings(
      [
        {
          namespace: "prod",
          scheduleCount: 1,
          failed: [{ ...failed, recoveredBy: "later completed action" }],
          stalled: [
            {
              ...failed,
              workflowId: "idle-chat",
              workflowType: "agentChatWorkflow",
              stallReasons: [],
            },
          ],
        },
      ],
      "temporal-evidence",
    );
    expect(
      findings.map((finding) => [finding.state, finding.severity]),
    ).toEqual([
      ["recovered", "info"],
      ["observing", "info"],
    ]);
  });

  test("groups repeated Temporal failures and observing workflows to prevent 1 MB audit payload bloat", () => {
    const { scheduleId: _omittedScheduleId, ...unscheduledBase } = failed;
    const manyRecovered: AuditTemporalExecution[] = Array.from(
      { length: 400 },
      (_, index) => ({
        ...failed,
        workflowId: `scheduled-action-${String(index)}`,
        runId: `run-${String(index)}`,
        startedAt: new Date(now.getTime() - index * 60_000).toISOString(),
        recoveredBy: "later completed action",
      }),
    );
    const manyActive: AuditTemporalExecution[] = Array.from(
      { length: 200 },
      (_, index) => ({
        ...unscheduledBase,
        workflowType: "agentTaskWorkflow",
        workflowId: `agent-task-${String(index)}`,
        runId: `run-active-${String(index)}`,
        startedAt: new Date(now.getTime() - index * 60_000).toISOString(),
      }),
    );
    const manyObserving: AuditTemporalExecution[] = Array.from(
      { length: 100 },
      (_, index) => ({
        ...unscheduledBase,
        workflowType: "agentChatWorkflow",
        workflowId: `chat-${String(index)}`,
        runId: `chat-run-${String(index)}`,
        startedAt: new Date(now.getTime() - index * 60_000).toISOString(),
        stallReasons: [],
      }),
    );

    const findings = temporalFindings(
      [
        {
          namespace: "prod",
          scheduleCount: 10,
          failed: [...manyRecovered, ...manyActive],
          stalled: manyObserving,
        },
      ],
      "temporal-evidence",
    );

    expect(findings).toHaveLength(3);
    expect(
      findings.map((finding) => [finding.state, finding.severity]),
    ).toEqual([
      ["recovered", "info"],
      ["active", "warning"],
      ["observing", "info"],
    ]);
    expect(findings[0]?.detail).toContain("occurrences=400");
    expect(findings[1]?.detail).toContain("occurrences=200");
    expect(findings[2]?.detail).toContain("occurrences=100");
    expect(Buffer.byteLength(JSON.stringify(findings))).toBeLessThan(2000);
  });
});
