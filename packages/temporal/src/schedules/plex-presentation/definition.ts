import { ScheduleOverlapPolicy } from "@temporalio/client";
import type { ScheduleDefinition } from "#schedules/schedule-types.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { PRESENTATION_SCHEDULE_ID } from "@shepherdjerred/media/plex-presentation";

export const MEDIA_PRESENTATION_SCHEDULE: ScheduleDefinition = {
  namespace: "prod",
  id: PRESENTATION_SCHEDULE_ID,
  workflowType: "compareMediaPlexPresentationWorkflow",
  args: [],
  timing: { kind: "interval", every: "24 hours" },
  taskQueue: TASK_QUEUES.WORKFLOWS,
  overlap: ScheduleOverlapPolicy.SKIP,
  catchupWindow: "1 hour",
  workflowExecutionTimeout: "25 minutes",
  initialPauseNote:
    "Kometa owns Plex presentation until the read-only comparison and owner approval",
  memo: "Compare household smart filters, IMDb and TMDb chart membership and protected Plex posters",
};
