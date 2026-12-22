import { expect, test } from "vitest";
import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { MEDIA_SCHEDULES } from "#schedules/media.ts";
import { QUEUE_WORKER_DEFINITIONS } from "#worker-config";

test("capacity schedule is paused and sampleMediaCapacity runs only on media-files", () => {
  expect(
    MEDIA_SCHEDULES.find((item) => item.id === "media-capacity"),
  ).toMatchObject({
    namespace: "prod",
    workflowType: "observeMediaCapacityWorkflow",
    timing: { kind: "interval", every: "5 minutes" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    initialPauseNote: expect.any(String),
  });
  const owners = QUEUE_WORKER_DEFINITIONS.filter(
    (item) =>
      item.kind === "activity" && "sampleMediaCapacity" in item.activities,
  ).map((item) => item.role);
  expect(owners).toEqual(["media-files"]);
});
