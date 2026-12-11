import { TestWorkflowEnvironment } from "@temporalio/testing";
import { describe, expect, test, vi } from "vitest";
import type { SeasonalAnnouncement } from "#shared/storm-seasonal-calendar.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  replayWorkflowHistory,
  runWorkflowWithActivityWorker,
} from "#workflows/test-support.ts";
import { stormSeasonalCalendar } from "./storm-seasonal-calendar.ts";

describe("Storm seasonal calendar Workflow", () => {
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
