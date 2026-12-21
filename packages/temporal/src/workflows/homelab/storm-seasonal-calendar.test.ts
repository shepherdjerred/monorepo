import { ApplicationFailure } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { execFileSync } from "node:child_process";
import { describe, expect, test, vi } from "vitest";
import type { ForumAnnouncement } from "@shepherdjerred/storm-forum/contracts";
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

async function executeScheduledSeasonalRun(
  environment: TestWorkflowEnvironment,
  workflowPath: string,
  options: {
    readonly announcements: readonly SeasonalAnnouncement[];
    readonly broadcastStormSeasonal: (
      notice: Pick<SeasonalAnnouncement, "eventId" | "kind">,
    ) => string;
    readonly publishForumAnnouncement: (notice: ForumAnnouncement) => {
      readonly status: string;
      readonly threadId: number;
      readonly url: string;
    };
    readonly publishStormSeasonalDiscord: (
      notice: SeasonalAnnouncement & { readonly forumUrl?: string },
    ) => string;
  },
) {
  const execution = await startSeasonalSchedule(environment);
  const workerOptions = {
    connection: environment.nativeConnection,
    namespace: "prod",
  };
  const paper = await Worker.create({
    ...workerOptions,
    taskQueue: TASK_QUEUES.MINING_RESET,
    activities: { broadcastStormSeasonal: options.broadcastStormSeasonal },
  });
  const forum = await Worker.create({
    ...workerOptions,
    taskQueue: TASK_QUEUES.STORM_FORUM_PROD,
    activities: { publishForumAnnouncement: options.publishForumAnnouncement },
  });
  const handle = environment.client.workflow.getHandle(
    execution.action.workflow.workflowId,
  );
  const run = () =>
    runWorkflowWithActivityWorker(environment, {
      namespace: "prod",
      activityTaskQueue: TASK_QUEUES.INFRA,
      workflowPath,
      activities: {
        prepareStormSeasonalAnnouncements: (scheduledAt: string) => ({
          status: "ready",
          day: stormSeasonalDate(new Date(scheduledAt)),
          announcements: options.announcements,
        }),
        publishStormSeasonalDiscord: options.publishStormSeasonalDiscord,
      },
      execute: () => paper.runUntil(forum.runUntil(handle.result())),
    });
  return { execution, handle, run };
}

function createSeasonalEnvironment() {
  return createLeasedLocalTemporalEnvironment({
    server: {
      namespace: "prod",
      executable: {
        type: "existing-path",
        path: execFileSync("mise", ["which", "temporal"], {
          encoding: "utf8",
          windowsHide: true,
        }).trim(),
      },
    },
  });
}

async function startSeasonalSchedule(environment: TestWorkflowEnvironment) {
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
  return vi.waitFor(
    async () => {
      const description = await schedule.describe();
      const action = description.info.recentActions[0];
      if (action === undefined) throw new Error("Schedule has not started");
      return action;
    },
    { timeout: 10_000 },
  );
}

describe("Storm seasonal calendar Workflow", () => {
  test("uses the production Schedule's actual timestamp and respects the disabled flag", async () => {
    const environment = await createSeasonalEnvironment();
    const prepareStormSeasonalAnnouncements = vi.fn((scheduledAt: string) =>
      Promise.resolve({
        status: "disabled",
        day: stormSeasonalDate(new Date(scheduledAt)),
      }),
    );
    try {
      const execution = await startSeasonalSchedule(environment);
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

  test("routes notices from the production Schedule to the three worker roles", async () => {
    const environment = await createSeasonalEnvironment();
    const start = {
      eventId: "winter_vigil",
      year: 2026,
      kind: "start",
      discord: "The Winter Vigil has begun!",
      discordImages: ["https://ts-mc.net/media/winter-vigil/snowy-spawn.webp"],
      inGame: "<aqua>The Winter Vigil has begun!</aqua>",
      forum: { title: "Winter Vigil", body: "[B]Light the Vigil[/B]" },
    } satisfies SeasonalAnnouncement;
    const lastDay = {
      ...start,
      kind: "lastDay",
      discord: "Last day of the Winter Vigil",
      inGame: "<aqua>Last day of the Winter Vigil</aqua>",
      forum: null,
    } satisfies SeasonalAnnouncement;
    const callOrder: string[] = [];
    const publishStormSeasonalDiscord = vi.fn(
      (notice: SeasonalAnnouncement & { readonly forumUrl?: string }) => {
        callOrder.push(`discord:${notice.kind}`);
        return "1350000000000000000";
      },
    );
    const broadcastStormSeasonal = vi.fn(
      (notice: Pick<SeasonalAnnouncement, "eventId" | "kind">) => {
        callOrder.push(`inGame:${notice.kind}`);
        return "sleeping";
      },
    );
    const forumUrl = "https://ts-mc.net/threads/winter-vigil.42/";
    const publishForumAnnouncement = vi.fn((_notice: ForumAnnouncement) => {
      callOrder.push("forum:start");
      return {
        status: "existing",
        threadId: 42,
        url: forumUrl,
      };
    });
    const workflowPath = new URL("../index.ts", import.meta.url).pathname;
    try {
      const { execution, handle, run } = await executeScheduledSeasonalRun(
        environment,
        workflowPath,
        {
          announcements: [start, lastDay],
          broadcastStormSeasonal,
          publishForumAnnouncement,
          publishStormSeasonalDiscord,
        },
      );
      const result = await run();
      expect(result).toEqual({
        status: "complete",
        day: stormSeasonalDate(execution.scheduledAt),
        occurrences: 2,
      });
      expect(publishStormSeasonalDiscord.mock.calls).toEqual([
        [{ ...start, forumUrl }],
        [lastDay],
      ]);
      expect(callOrder.indexOf("forum:start")).toBeLessThan(
        callOrder.indexOf("discord:start"),
      );
      expect(broadcastStormSeasonal.mock.calls).toEqual([
        [{ eventId: start.eventId, kind: "start" }],
        [{ eventId: start.eventId, kind: "lastDay" }],
      ]);
      expect(publishForumAnnouncement).toHaveBeenCalledExactlyOnceWith({
        key: ["seasonal", "winter-vigil", "2026"].join("-"),
        node: "news",
        authorId: 1,
        title: start.forum.title,
        message: start.forum.body,
      });
      await replayWorkflowHistory(workflowPath, handle);
    } finally {
      await environment.teardown();
    }
  }, 60_000);
});

describe("Storm seasonal calendar failure isolation and dry runs", () => {
  test("still publishes Discord and in-game notices if forum posting fails", async () => {
    const environment = await createSeasonalEnvironment();
    const start = {
      eventId: "winter_vigil",
      year: 2026,
      kind: "start",
      discord: "The Winter Vigil has begun!",
      discordImages: [],
      inGame: "<aqua>The Winter Vigil has begun!</aqua>",
      forum: { title: "Winter Vigil", body: "[B]Light the Vigil[/B]" },
    } satisfies SeasonalAnnouncement;
    const publishStormSeasonalDiscord = vi.fn(
      (_notice: SeasonalAnnouncement & { readonly forumUrl?: string }) =>
        "1350000000000000000",
    );
    const broadcastStormSeasonal = vi.fn(
      (_notice: Pick<SeasonalAnnouncement, "eventId" | "kind">) => "sent",
    );
    const publishForumAnnouncement = vi.fn((_notice: ForumAnnouncement) => {
      throw ApplicationFailure.nonRetryable("XenForo unavailable");
    });
    const workflowPath = new URL("../index.ts", import.meta.url).pathname;
    try {
      const { run } = await executeScheduledSeasonalRun(
        environment,
        workflowPath,
        {
          announcements: [start],
          broadcastStormSeasonal,
          publishForumAnnouncement,
          publishStormSeasonalDiscord,
        },
      );
      await expect(run()).rejects.toMatchObject({
        cause: {
          message:
            "One or more seasonal destinations failed; inspect the delivery receipts",
          nonRetryable: true,
        },
      });
      expect(publishStormSeasonalDiscord).toHaveBeenCalledExactlyOnceWith(
        start,
      );
      expect(broadcastStormSeasonal).toHaveBeenCalledExactlyOnceWith({
        eventId: start.eventId,
        kind: "start",
      });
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
        discordImages: [],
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
