import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import type { AnalyticsActivities } from "#activities/infra/analytics/index.ts";
import type { AnalyticsMaintenanceResult } from "#activities/infra/analytics/analytics-maintenance.ts";
import type { AnalyticsPinterestSyncResult } from "#activities/infra/analytics/analytics-pinterest-sync.ts";
import type { StormDiscordInvitesSyncResult } from "#activities/infra/analytics/analytics-storm-discord-invites-sync.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { runWorkflowWithActivityWorker } from "#workflows/test-support.ts";
import {
  runAnalyticsMaintenanceWorkflow,
  runAnalyticsPinterestSyncWorkflow,
  runStormDiscordInvitesSyncWorkflow,
} from "./analytics.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const WORKFLOW_BUNDLE_PATH = new URL("../index.ts", import.meta.url).pathname;

let environment: TestWorkflowEnvironment;

beforeAll(async () => {
  environment = await TestWorkflowEnvironment.createTimeSkipping();
}, 60_000);

afterAll(async () => {
  await environment.teardown();
});

async function executeAndReplay<T>(input: {
  readonly workflowId: string;
  readonly activities: AnalyticsActivities;
  readonly execute: () => Promise<T>;
}): Promise<T> {
  const result = await runWorkflowWithActivityWorker(environment, {
    activityTaskQueue: TASK_QUEUES.INFRA,
    workflowPath: WORKFLOW_BUNDLE_PATH,
    activities: input.activities,
    execute: input.execute,
  });
  const history = await environment.client.workflow
    .getHandle(input.workflowId)
    .fetchHistory();
  await Worker.runReplayHistory(
    { workflowBundle: await workflowBundleFor(WORKFLOW_BUNDLE_PATH) },
    history,
  );
  return result;
}

describe("analytics workflows", () => {
  test("runAnalyticsPinterestSyncWorkflow executes on infra queue and replays cleanly", async () => {
    const expected: AnalyticsPinterestSyncResult = {
      status: "synced",
      adAccountId: "549768245877",
      startDate: "2026-11-06",
      endDate: "2026-12-05",
      entitiesUpserted: 12,
      metricsUpserted: 180,
    };
    const workflowId = `test-analytics-pinterest-sync-${randomUUID()}`;
    const result = await executeAndReplay({
      workflowId,
      activities: {
        syncAnalyticsPinterest: () => Promise.resolve(expected),
        runAnalyticsMaintenance: () =>
          Promise.resolve({
            status: "skipped",
            reason: "unconfigured",
            missingEnv: [],
          }),
        syncStormDiscordInvites: () =>
          Promise.resolve({
            status: "skipped",
            reason: "unconfigured",
            missingEnv: [],
          }),
      },
      execute: () =>
        environment.client.workflow.execute(runAnalyticsPinterestSyncWorkflow, {
          args: [],
          taskQueue: TASK_QUEUES.WORKFLOWS,
          workflowId,
        }),
    });

    expect(result).toEqual(expected);
  }, 60_000);

  test("runAnalyticsMaintenanceWorkflow executes on infra queue and replays cleanly", async () => {
    const expected: AnalyticsMaintenanceResult = {
      status: "completed",
      partitionsCreated: 1,
      partitionsDropped: ["events_2024_11"],
      rollupsRefreshed: 3,
    };
    const workflowId = `test-analytics-maintenance-${randomUUID()}`;
    const result = await executeAndReplay({
      workflowId,
      activities: {
        syncAnalyticsPinterest: () =>
          Promise.resolve({
            status: "skipped",
            reason: "unconfigured",
            missingEnv: [],
          }),
        runAnalyticsMaintenance: () => Promise.resolve(expected),
        syncStormDiscordInvites: () =>
          Promise.resolve({
            status: "skipped",
            reason: "unconfigured",
            missingEnv: [],
          }),
      },
      execute: () =>
        environment.client.workflow.execute(runAnalyticsMaintenanceWorkflow, {
          args: [],
          taskQueue: TASK_QUEUES.WORKFLOWS,
          workflowId,
        }),
    });

    expect(result).toEqual(expected);
  }, 60_000);

  test("runStormDiscordInvitesSyncWorkflow executes on infra queue and replays cleanly", async () => {
    const expected: StormDiscordInvitesSyncResult = {
      status: "synced",
      scope: "channel",
      inviteCount: 22,
      inserted: 22,
      duplicates: 0,
    };
    const workflowId = `test-storm-discord-invites-sync-${randomUUID()}`;
    const result = await executeAndReplay({
      workflowId,
      activities: {
        syncAnalyticsPinterest: () =>
          Promise.resolve({
            status: "skipped",
            reason: "unconfigured",
            missingEnv: [],
          }),
        runAnalyticsMaintenance: () =>
          Promise.resolve({
            status: "skipped",
            reason: "unconfigured",
            missingEnv: [],
          }),
        syncStormDiscordInvites: () => Promise.resolve(expected),
      },
      execute: () =>
        environment.client.workflow.execute(
          runStormDiscordInvitesSyncWorkflow,
          {
            args: [],
            taskQueue: TASK_QUEUES.WORKFLOWS,
            workflowId,
          },
        ),
    });

    expect(result).toEqual(expected);
  }, 60_000);

  test("both workflows propagate skipped unconfigured outcomes cleanly", async () => {
    const activities: AnalyticsActivities = {
      syncAnalyticsPinterest: () =>
        Promise.resolve({
          status: "skipped",
          reason: "unconfigured",
          missingEnv: ["ANALYTICS_URL"],
        }),
      runAnalyticsMaintenance: () =>
        Promise.resolve({
          status: "skipped",
          reason: "unconfigured",
          missingEnv: ["ANALYTICS_URL"],
        }),
      syncStormDiscordInvites: () =>
        Promise.resolve({
          status: "skipped",
          reason: "unconfigured",
          missingEnv: ["ANALYTICS_URL"],
        }),
    };

    const [syncResult, maintenanceResult] = await runWorkflowWithActivityWorker(
      environment,
      {
        activityTaskQueue: TASK_QUEUES.INFRA,
        workflowPath: WORKFLOW_BUNDLE_PATH,
        activities,
        execute: async () => {
          const sync = await environment.client.workflow.execute(
            runAnalyticsPinterestSyncWorkflow,
            {
              args: [],
              taskQueue: TASK_QUEUES.WORKFLOWS,
              workflowId: `test-analytics-pinterest-skip-${randomUUID()}`,
            },
          );
          const maintenance = await environment.client.workflow.execute(
            runAnalyticsMaintenanceWorkflow,
            {
              args: [],
              taskQueue: TASK_QUEUES.WORKFLOWS,
              workflowId: `test-analytics-maintenance-skip-${randomUUID()}`,
            },
          );
          return [sync, maintenance] as const;
        },
      },
    );

    expect(syncResult).toEqual({
      status: "skipped",
      reason: "unconfigured",
      missingEnv: ["ANALYTICS_URL"],
    });
    expect(maintenanceResult).toEqual({
      status: "skipped",
      reason: "unconfigured",
      missingEnv: ["ANALYTICS_URL"],
    });
  }, 60_000);
});
