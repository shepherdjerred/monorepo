import { execFileSync } from "node:child_process";
import {
  ScheduleOverlapPolicy,
  WorkflowFailedError,
  type ScheduleHandle,
} from "@temporalio/client";
import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";
import {
  assessReruns,
  triggerRerun,
} from "#activities/maintenance/schedule-reruns/core.ts";
import { scheduleRerunServer } from "#activities/maintenance/schedule-reruns/activities.ts";
import { createLeasedLocalTemporalEnvironment } from "#lib/fixtures/temporal-lease.ts";
import type { RerunnableSchedule } from "#schedules/reruns/policy.ts";
import type {
  ScheduleRerunPlan,
  TriggerRerunInput,
} from "#shared/schedule-reruns/types.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  replayWorkflowHistory,
  runWorkflowWithActivityWorker,
  setupWorkflowTestEnvironment,
} from "#workflows/test-support.ts";

const workflowPath = new URL("../index.ts", import.meta.url).pathname;

const due = (scheduleId: string) => ({
  scheduleId,
  decision: {
    kind: "rerun" as const,
    failedRunId: `${scheduleId}-run`,
    rerunNumber: 1,
  },
});

describe("runScheduleReruns", () => {
  const environment = setupWorkflowTestEnvironment();

  async function run(
    plan: ScheduleRerunPlan,
    triggerScheduleRerun: (input: TriggerRerunInput) => { started: boolean },
  ) {
    const workflowId = `schedule-reruns-${crypto.randomUUID()}`;
    const result = runWorkflowWithActivityWorker(environment(), {
      activityTaskQueue: TASK_QUEUES.OPS,
      workflowPath,
      activities: { planScheduleReruns: () => plan, triggerScheduleRerun },
      execute: () =>
        environment().client.workflow.execute("runScheduleReruns", {
          workflowId,
          taskQueue: TASK_QUEUES.WORKFLOWS,
        }),
    });
    const settled = await Promise.allSettled([result]);
    await replayWorkflowHistory(
      workflowPath,
      environment().client.workflow.getHandle(workflowId),
    );
    return settled[0];
  }

  test("triggers only the schedules that are due, and replays", async () => {
    const trigger = vi.fn(() => ({ started: true }));
    const plan: ScheduleRerunPlan = {
      enabled: true,
      assessments: [
        { scheduleId: "ok", decision: { kind: "idle" } },
        due("daily"),
        { scheduleId: "spent", decision: { kind: "exhausted", reruns: 2 } },
      ],
    };
    expect(await run(plan, trigger)).toEqual({
      status: "fulfilled",
      value: plan,
    });
    expect(trigger).toHaveBeenCalledExactlyOnceWith({
      scheduleId: "daily",
      failedRunId: "daily-run",
    });
  });

  test("a disabled plan triggers nothing", async () => {
    const trigger = vi.fn(() => ({ started: true }));
    const settled = await run({ enabled: false, assessments: [] }, trigger);
    expect(settled.status).toBe("fulfilled");
    expect(trigger).not.toHaveBeenCalled();
  });

  test("a failed trigger is not retried, does not block the rest, and fails the run", async () => {
    const trigger = vi.fn(({ scheduleId }: TriggerRerunInput) => {
      if (scheduleId === "first") throw new Error("reply lost");
      return { started: true };
    });
    const settled = await run(
      { enabled: true, assessments: [due("first"), due("second")] },
      trigger,
    );
    expect(trigger.mock.calls.map(([input]) => input.scheduleId)).toEqual([
      "first",
      "second",
    ]);
    if (settled.status !== "rejected") throw new Error("expected a failure");
    expect(settled.reason).toBeInstanceOf(WorkflowFailedError);
    expect(settled.reason).toHaveProperty(
      "cause.type",
      "ScheduleRerunTriggerFailed",
    );
  });
});

describe("a rerun against a Temporal server", () => {
  const DAILY: RerunnableSchedule = {
    id: "rerun-daily",
    cron: { expression: "0 5 * * *", timezone: "UTC" },
    maxReruns: 1,
    delayMs: 0,
    executionTimeoutMs: 1000,
  };
  let local: Awaited<ReturnType<typeof createLeasedLocalTemporalEnvironment>>;
  let handle: ScheduleHandle;

  beforeAll(async () => {
    local = await createLeasedLocalTemporalEnvironment({
      server: {
        executable: {
          type: "existing-path",
          path: execFileSync("mise", ["which", "temporal"], {
            encoding: "utf8",
            windowsHide: true,
          }).trim(),
        },
      },
    });
    handle = await local.client.schedule.create({
      scheduleId: DAILY.id,
      spec: { cronExpressions: [DAILY.cron.expression] },
      policies: { overlap: ScheduleOverlapPolicy.SKIP },
      action: {
        type: "startWorkflow",
        workflowType: "fetchSkillCappedManifest",
        taskQueue: TASK_QUEUES.WORKFLOWS,
        args: [],
        // Nothing serves the task queue, so every run times out.
        workflowExecutionTimeout: "1 second",
      },
    });
  }, 60_000);

  afterAll(async () => {
    await local.teardown();
  });

  async function waitForTimedOutRuns(count: number): Promise<void> {
    await vi.waitFor(
      async () => {
        const { info } = await handle.describe();
        expect(info.recentActions).toHaveLength(count);
        const last = info.recentActions.at(-1)?.action.workflow.workflowId;
        const run = await local.client.workflow
          .getHandle(last ?? "")
          .describe();
        expect(run.status.name).toBe("TIMED_OUT");
      },
      { timeout: 20_000, interval: 200 },
    );
  }

  test("counts its reruns from the schedule and never triggers one twice", async () => {
    const server = scheduleRerunServer(local.client);
    const assess = async () => {
      const [assessment] = await assessReruns(server, [DAILY], new Date());
      return assessment?.decision;
    };
    expect(await assess()).toEqual({ kind: "idle" });

    // Run the last day's slot, the way the schedule itself would have.
    await handle.backfill({
      start: new Date(Date.now() - 24 * 60 * 60_000),
      end: new Date(),
      overlap: ScheduleOverlapPolicy.ALLOW_ALL,
    });
    await waitForTimedOutRuns(1);
    const decision = await assess();
    if (decision?.kind !== "rerun") throw new Error("expected a rerun");
    expect(decision.rerunNumber).toBe(1);

    const input = { scheduleId: DAILY.id, failedRunId: decision.failedRunId };
    const trigger = () => triggerRerun(server, [DAILY], input, new Date());
    expect(await trigger()).toEqual({ started: true });
    await vi.waitFor(async () => {
      const { info } = await handle.describe();
      expect(info.recentActions).toHaveLength(2);
    });
    // The same request again, as after a lost reply: during the run, and after.
    expect(await trigger()).toEqual({ started: false });
    await waitForTimedOutRuns(2);
    expect(await trigger()).toEqual({ started: false });
    expect(await assess()).toEqual({ kind: "exhausted", reruns: 1 });
    const { info } = await handle.describe();
    expect(info.numActionsTaken).toBe(2);
  }, 60_000);

  test("an operator's termination is left alone", async () => {
    await handle.trigger(ScheduleOverlapPolicy.SKIP);
    const server = scheduleRerunServer(local.client);
    await vi.waitFor(async () => {
      const { info } = await handle.describe();
      expect(info.recentActions).toHaveLength(3);
    });
    const { info } = await handle.describe();
    await local.client.workflow
      .getHandle(info.recentActions.at(-1)?.action.workflow.workflowId ?? "")
      .terminate("operator");
    const [assessment] = await assessReruns(server, [DAILY], new Date());
    expect(assessment?.decision).toEqual({
      kind: "refused",
      reason: "operator_stopped",
    });
  }, 60_000);
});
