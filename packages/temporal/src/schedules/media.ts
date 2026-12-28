import { ScheduleOverlapPolicy } from "@temporalio/client";
import type { ScheduleDefinition } from "./schedule-types.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import type { Duration } from "@temporalio/common";

/** Schedules that still carry this note were never switched on. */
const RETIRED_PAUSE_NOTES = [
  "Awaiting media database and compatible workers",
] as const;

const cadences: { kind: string; every: Duration }[] = [
  { kind: "downloads", every: "1 minute" },
  { kind: "watch", every: "5 minutes" },
  { kind: "feeds", every: "15 minutes" },
  { kind: "due", every: "6 hours" },
  { kind: "inventory", every: "24 hours" },
];

export const MEDIA_SCHEDULES: ScheduleDefinition[] = [
  {
    namespace: "prod",
    id: "media-capacity",
    workflowType: "observeMediaCapacityWorkflow",
    args: [],
    timing: { kind: "interval", every: "5 minutes" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: "5 minutes",
    workflowExecutionTimeout: "5 minutes",
    retiredPauseNotes: [
      "Awaiting capacity observation acceptance and compatible workers",
    ],
    memo: "Observe canonical media library and downloads capacity without granting file authority",
  },
  {
    namespace: "prod",
    id: "media-outbox",
    workflowType: "dispatchMediaOutboxWorkflow",
    args: [],
    timing: { kind: "interval", every: "1 minute" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: "5 minutes",
    workflowExecutionTimeout: "10 minutes",
    initialPauseNote: "Awaiting media database and compatible workers",
    memo: "Dispatch durable media commands",
  },
  {
    namespace: "prod",
    id: "media-library-scan",
    workflowType: "scanMediaLibraryWorkflow",
    args: [],
    timing: { kind: "interval", every: "6 hours" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: "5 minutes",
    workflowExecutionTimeout: "30 minutes",
    memo: "Adopt new library files and record deleted ones",
  },
  {
    namespace: "prod",
    id: "media-legacy-handover",
    workflowType: "handOverLegacyTitlesWorkflow",
    args: [{}],
    timing: { kind: "interval", every: "15 minutes" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: "5 minutes",
    workflowExecutionTimeout: "14 minutes",
    memo: "Move titles from Sonarr and Radarr to Media once they have arrived",
  },
  {
    namespace: "prod",
    id: "media-link-check",
    workflowType: "checkMediaLinksWorkflow",
    args: [],
    timing: { kind: "interval", every: "24 hours" },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: "1 hour",
    workflowExecutionTimeout: "15 minutes",
    memo: "Check that everything a media request depends on works",
  },
  ...cadences.map((entry): ScheduleDefinition => ({
    namespace: "prod",
    id: `media-${entry.kind}`,
    workflowType: "sweepMediaWorkflow",
    args: [{ kind: entry.kind }],
    timing: { kind: "interval", every: entry.every },
    taskQueue: TASK_QUEUES.WORKFLOWS,
    overlap: ScheduleOverlapPolicy.SKIP,
    catchupWindow: "5 minutes",
    workflowExecutionTimeout: "1 hour",
    retiredPauseNotes: RETIRED_PAUSE_NOTES,
    memo: `Bounded media ${entry.kind} reconciliation`,
  })),
];
