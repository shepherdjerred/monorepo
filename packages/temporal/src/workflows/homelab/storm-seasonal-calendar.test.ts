import { TestWorkflowEnvironment } from "@temporalio/testing";
import { execFileSync } from "node:child_process";
import { describe, expect, test, vi } from "vitest";
import { createLeasedLocalTemporalEnvironment } from "#lib/fixtures/temporal-lease.ts";
import {
  STORM_SEASONAL_SCHEDULE_ID,
  stormSeasonalDate,
  type SeasonalAnnouncement,
} from "#shared/storm-seasonal-calendar.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  replayWorkflowHistory,
  runWorkflowWithActivityWorker,
} from "#workflows/test-support.ts";
import { stormSeasonalCalendar } from "./storm-seasonal-calendar.ts";

describe("Storm seasonal calendar Workflow", () => {
  test("uses the production Schedule's actual timestamp and respects the disabled flag", async () => {
    const environment = await createLeasedLocalTemporalEnvironment({
      server: {
        namespace: "prod",
        executable: {
          type: "existing-path",
          path: execFileSync("mise", ["which", "temporal"], {
            encoding: "utf8",
          }).trim(),
        },
      },
    });
    const prepareStormSeasonalAnnouncements = vi.fn((scheduledAt: string) =>
      Promise.resolve({
        status: "disabled",
        day: stormSeasonalDate(new Date(scheduledAt)),
      }),
    );
    try {
      const schedule = await environment.client.schedule.create({
        scheduleId: STORM_SEASONAL_SCHEDULE_ID,
        spec: { intervals: [{ every: "1 hour" }] },
        action: {
          type: "startWorkflow",
          workflowType: stormSeasonalCalendar,
          taskQueue: TASK_QUEUES.WORKFLOWS,
          args: [],
        },
        state: { paused: true },
      });
      await schedule.trigger();
      const execution = await vi.waitFor(
        async () => {
          const description = await schedule.describe();
          const action = description.info.recentActions[0];
          if (action === undefined) throw new Error("Schedule has not started");
          return action;
        },
        { timeout: 10_000 },
      );
      const result = await runWorkflowWithActivityWorker(environment, {
        namespace: "prod",
        activityTaskQueue: TASK_QUEUES.INFRA,
        workflowPath: new URL("../index.ts", import.meta.url).pathname,
        activities: { prepareStormSeasonalAnnouncements },
        execute: () =>
          environment.client.workflow
            .getHandle(execution.action.workflow.workflowId)
            .result(),
      });
      expect(result).toEqual({
        status: "disabled",
        day: stormSeasonalDate(execution.scheduledAt),
      });
      // Temporal records the scheduled start search attribute to the second.
      execution.scheduledAt.setUTCMilliseconds(0);
      expect(prepareStormSeasonalAnnouncements).toHaveBeenCalledExactlyOnceWith(
        execution.scheduledAt.toISOString(),
      );
    } finally {
      await environment.teardown();
    }
  }, 60_000);

  test("returns a dry run through the planner without invoking a publisher", async () => {
    const environment = await TestWorkflowEnvironment.createTimeSkipping();
    const day = "2026-12-24";
    const announcements: SeasonalAnnouncement[] = [
      {
        eventId: "winter_vigil",
        year: 2026,
        kind: "start",
        discord: "The Winter Vigil has begun!",
        inGame: "<aqua>The Winter Vigil has begun!</aqua>",
        forum: { title: "Winter Vigil", body: "[B]Light the Vigil[/B]" },
      },
    ];
    const planStormSeasonalAnnouncements = vi.fn((_day: string) =>
      Promise.resolve(announcements),
    );
    const workflowId = `test-storm-seasonal-${crypto.randomUUID()}`;
    const workflowPath = new URL("../index.ts", import.meta.url).pathname;
    try {
      const result = await runWorkflowWithActivityWorker(environment, {
        activityTaskQueue: TASK_QUEUES.INFRA,
        workflowPath,
        activities: { planStormSeasonalAnnouncements },
        execute: () =>
          environment.client.workflow.execute(stormSeasonalCalendar, {
            workflowId,
            taskQueue: TASK_QUEUES.WORKFLOWS,
            args: [{ dryRun: day }],
          }),
      });
      expect(result).toEqual({ status: "dry-run", day, announcements });
      expect(planStormSeasonalAnnouncements).toHaveBeenCalledExactlyOnceWith(
        day,
      );
      await replayWorkflowHistory(
        workflowPath,
        environment.client.workflow.getHandle(workflowId),
      );
    } finally {
      await environment.teardown();
    }
  }, 60_000);
});
