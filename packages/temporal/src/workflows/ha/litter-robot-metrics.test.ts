import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import type { LitterRobotMetricsPollResult } from "#activities/ha/litter-robot-metrics.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";
import { runLitterRobotMetricsPoll } from "./litter-robot-metrics.ts";

let env: TestWorkflowEnvironment;

beforeAll(async () => {
  env = await TestWorkflowEnvironment.createTimeSkipping();
}, 60_000);

afterAll(async () => {
  await env.teardown();
});

describe("runLitterRobotMetricsPoll", () => {
  test("executes pollLitterRobotMetrics on the home task queue and returns its summary", async () => {
    const expected: LitterRobotMetricsPollResult = {
      homeAssistantUp: true,
      whiskerUp: true,
      sourceFresh: true,
      litterHaMismatch: false,
      errors: [],
    };
    let calls = 0;

    const worker = await Worker.create({
      connection: env.nativeConnection,
      taskQueue: TASK_QUEUES.HOME,
      workflowBundle: await workflowBundleFor(
        new URL("../index.ts", import.meta.url).pathname,
      ),
      activities: {
        pollLitterRobotMetrics:
          async (): Promise<LitterRobotMetricsPollResult> => {
            calls += 1;
            return expected;
          },
      },
    });

    const result = await worker.runUntil(async () =>
      env.client.workflow.execute(runLitterRobotMetricsPoll, {
        taskQueue: TASK_QUEUES.HOME,
        workflowId: `litter-robot-metrics-test-${crypto.randomUUID()}`,
      }),
    );

    expect(calls).toBe(1);
    expect(result).toEqual(expected);
  }, 60_000);
});
