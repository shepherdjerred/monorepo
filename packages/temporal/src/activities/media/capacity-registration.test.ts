import { expect, test } from "vitest";
import { ScheduleOverlapPolicy } from "@temporalio/client";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { MEDIA_SCHEDULES } from "#schedules/media.ts";
import { QUEUE_WORKER_DEFINITIONS } from "#worker-config";

test("capacity schedule retires initial pause and sampleMediaCapacity runs only on media-files", () => {
  const schedule = MEDIA_SCHEDULES.find((item) => item.id === "media-capacity");
  expect(schedule).toMatchObject({
    namespace: "prod",
    workflowType: "observeMediaCapacityWorkflow",
    timing: { kind: "interval", every: "5 minutes" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    retiredPauseNotes: [
      "Awaiting capacity observation acceptance and compatible workers",
    ],
  });
  expect(schedule?.initialPauseNote).toBeUndefined();
  const owners = QUEUE_WORKER_DEFINITIONS.filter(
    (item) =>
      item.kind === "activity" && "sampleMediaCapacity" in item.activities,
  ).map((item) => item.role);
  expect(owners).toEqual(["media-files"]);
});
