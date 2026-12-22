import { z } from "zod/v4";

export type WorkflowTimeoutClassification =
  | "workflow-task"
  | "activity"
  | "execution"
  | "unknown";

export type WorkflowTimeoutHistoryClassification = {
  classification: WorkflowTimeoutClassification;
  workflowTaskScheduled: boolean;
  workflowTaskStarted: boolean;
  workflowTaskScheduledButNotStarted: boolean;
  activityScheduled: boolean;
  activityStarted: boolean;
  activityScheduledButNotStarted: boolean;
  activityScheduleToStartTimedOut: boolean;
};

const ProtobufLongSchema = z.object({
  low: z.number().int(),
  high: z.number().int(),
  unsigned: z.boolean(),
});
const UnknownRecordSchema = z.object({}).catchall(z.unknown());
const HistorySchema = z.object({
  events: z.array(z.unknown()).optional(),
});

const TIMEOUT_CLASSIFICATIONS: Readonly<
  Record<string, WorkflowTimeoutClassification>
> = {
  EVENT_TYPE_WORKFLOW_TASK_TIMED_OUT: "workflow-task",
  EVENT_TYPE_ACTIVITY_TASK_TIMED_OUT: "activity",
  EVENT_TYPE_WORKFLOW_EXECUTION_TIMED_OUT: "execution",
};

export function eventRecord(
  event: unknown,
): Record<string, unknown> | undefined {
  return typeof event !== "object" || event === null
    ? undefined
    : UnknownRecordSchema.parse(event);
}

function eventId(value: unknown): string | undefined {
  if (typeof value === "string" || typeof value === "number") {
    return String(value);
  }
  if (typeof value === "bigint") {
    return value.toString();
  }

  // Temporal's protobuf history uses Long objects for event IDs. Convert the
  // stable two-word representation so this does not depend on Long's runtime
  // implementation or its prototype methods.
  const parsed = ProtobufLongSchema.safeParse(value);
  if (!parsed.success) {
    return undefined;
  }
  const { low, high, unsigned } = parsed.data;
  const magnitude = (BigInt(high >>> 0) << 32n) + BigInt(low >>> 0);
  return (
    unsigned || high >= 0 ? magnitude : magnitude - (1n << 64n)
  ).toString();
}

function scheduledEventId(event: unknown): string | undefined {
  const record = eventRecord(event);
  return record === undefined
    ? undefined
    : eventId(record["eventId"] ?? record["event_id"]);
}

function startedActivityScheduledEventId(event: unknown): string | undefined {
  const record = eventRecord(event);
  if (record === undefined) {
    return undefined;
  }
  const attributes =
    record["activityTaskStartedEventAttributes"] ??
    record["activity_task_started_event_attributes"];
  const attributesRecord = eventRecord(attributes);
  return attributesRecord === undefined
    ? undefined
    : eventId(
        attributesRecord["scheduledEventId"] ??
          attributesRecord["scheduled_event_id"],
      );
}

function startedWorkflowTaskScheduledEventId(
  event: unknown,
): string | undefined {
  const record = eventRecord(event);
  if (record === undefined) {
    return undefined;
  }
  const attributes =
    record["workflowTaskStartedEventAttributes"] ??
    record["workflow_task_started_event_attributes"];
  const attributesRecord = eventRecord(attributes);
  return attributesRecord === undefined
    ? undefined
    : eventId(
        attributesRecord["scheduledEventId"] ??
          attributesRecord["scheduled_event_id"],
      );
}

function timedOutWorkflowTaskScheduledEventId(
  event: unknown,
): string | undefined {
  const record = eventRecord(event);
  if (record === undefined) {
    return undefined;
  }
  const attributes =
    record["workflowTaskTimedOutEventAttributes"] ??
    record["workflow_task_timed_out_event_attributes"];
  const attributesRecord = eventRecord(attributes);
  return attributesRecord === undefined
    ? undefined
    : eventId(
        attributesRecord["scheduledEventId"] ??
          attributesRecord["scheduled_event_id"],
      );
}

function timedOutActivityTaskScheduledEventId(
  event: unknown,
): string | undefined {
  const record = eventRecord(event);
  if (record === undefined) {
    return undefined;
  }
  const attributes =
    record["activityTaskTimedOutEventAttributes"] ??
    record["activity_task_timed_out_event_attributes"];
  const attributesRecord = eventRecord(attributes);
  return attributesRecord === undefined
    ? undefined
    : eventId(
        attributesRecord["scheduledEventId"] ??
          attributesRecord["scheduled_event_id"],
      );
}

function isScheduleToStartTimeout(value: unknown): boolean {
  return typeof value === "string"
    ? value.toUpperCase().includes("SCHEDULE_TO_START")
    : value === 2;
}

function activityTaskTimedOutAsScheduleToStart(event: unknown): boolean {
  const record = eventRecord(event);
  if (record === undefined) {
    return false;
  }
  const attributes =
    record["activityTaskTimedOutEventAttributes"] ??
    record["activity_task_timed_out_event_attributes"];
  const attributesRecord = eventRecord(attributes);
  if (attributesRecord === undefined) {
    return false;
  }
  const failure = eventRecord(
    attributesRecord["failure"] ?? attributesRecord["failure_info"],
  );
  const timeoutFailureInfo = eventRecord(
    failure?.["timeoutFailureInfo"] ?? failure?.["timeout_failure_info"],
  );
  return isScheduleToStartTimeout(
    timeoutFailureInfo?.["timeoutType"] ??
      timeoutFailureInfo?.["timeout_type"] ??
      attributesRecord["timeoutType"] ??
      attributesRecord["timeout_type"],
  );
}

export function historyEvents(history: unknown): readonly unknown[] {
  if (Array.isArray(history)) {
    return history;
  }
  return typeof history !== "object" || history === null
    ? []
    : (HistorySchema.parse(history).events ?? []);
}

export function eventTypeName(value: unknown): string | undefined {
  if (typeof value === "string") {
    return value.toUpperCase().replaceAll(/[^A-Z0-9]+/g, "_");
  }
  if (typeof value !== "number") {
    return undefined;
  }
  // These are the stable Temporal HistoryEvent enum values used by
  // @temporalio/client's fetchHistory() protobuf objects.
  switch (value) {
    case 4:
      return "EVENT_TYPE_WORKFLOW_EXECUTION_TIMED_OUT";
    case 5:
      return "EVENT_TYPE_WORKFLOW_TASK_SCHEDULED";
    case 6:
      return "EVENT_TYPE_WORKFLOW_TASK_STARTED";
    case 7:
      return "EVENT_TYPE_WORKFLOW_TASK_COMPLETED";
    case 8:
      return "EVENT_TYPE_WORKFLOW_TASK_TIMED_OUT";
    case 9:
      return "EVENT_TYPE_WORKFLOW_TASK_FAILED";
    case 10:
      return "EVENT_TYPE_ACTIVITY_TASK_SCHEDULED";
    case 11:
      return "EVENT_TYPE_ACTIVITY_TASK_STARTED";
    case 14:
      return "EVENT_TYPE_ACTIVITY_TASK_TIMED_OUT";
    default:
      return undefined;
  }
}

export function eventType(event: unknown): unknown {
  const record = eventRecord(event);
  return record?.["eventType"] ?? record?.["event_type"];
}

function isUnclosedScheduledEvent(
  scheduledId: string,
  startedEventIds: ReadonlySet<string>,
  closedEventIds: ReadonlySet<string>,
): boolean {
  return !startedEventIds.has(scheduledId) && !closedEventIds.has(scheduledId);
}

type TimeoutHistoryState = {
  workflowTaskScheduled: boolean;
  workflowTaskStarted: boolean;
  activityScheduled: boolean;
  activityStarted: boolean;
  activityScheduleToStartTimedOut: boolean;
  scheduledWorkflowTaskEventIds: Set<string>;
  startedWorkflowTaskScheduledEventIds: Set<string>;
  timedOutWorkflowTaskScheduledEventIds: Set<string>;
  scheduledActivityEventIds: Set<string>;
  startedActivityScheduledEventIds: Set<string>;
  closedActivityScheduledEventIds: Set<string>;
  latestTimeout: WorkflowTimeoutClassification | undefined;
};

function addIfDefined(target: Set<string>, value: string | undefined): void {
  if (value !== undefined) {
    target.add(value);
  }
}

function recordHistoryEvent(state: TimeoutHistoryState, event: unknown): void {
  const name = eventTypeName(eventType(event));
  if (name === undefined) {
    return;
  }
  const timeoutClassification = TIMEOUT_CLASSIFICATIONS[name];
  if (timeoutClassification !== undefined) {
    state.latestTimeout = timeoutClassification;
  }
  switch (name) {
    case "EVENT_TYPE_WORKFLOW_TASK_SCHEDULED":
      state.workflowTaskScheduled = true;
      addIfDefined(
        state.scheduledWorkflowTaskEventIds,
        scheduledEventId(event),
      );
      break;
    case "EVENT_TYPE_WORKFLOW_TASK_STARTED":
      state.workflowTaskStarted = true;
      addIfDefined(
        state.startedWorkflowTaskScheduledEventIds,
        startedWorkflowTaskScheduledEventId(event),
      );
      break;
    case "EVENT_TYPE_ACTIVITY_TASK_SCHEDULED":
      state.activityScheduled = true;
      addIfDefined(state.scheduledActivityEventIds, scheduledEventId(event));
      break;
    case "EVENT_TYPE_ACTIVITY_TASK_STARTED":
      state.activityStarted = true;
      addIfDefined(
        state.startedActivityScheduledEventIds,
        startedActivityScheduledEventId(event),
      );
      break;
    case "EVENT_TYPE_WORKFLOW_TASK_TIMED_OUT":
      addIfDefined(
        state.timedOutWorkflowTaskScheduledEventIds,
        timedOutWorkflowTaskScheduledEventId(event),
      );
      break;
    case "EVENT_TYPE_ACTIVITY_TASK_TIMED_OUT":
      addIfDefined(
        state.closedActivityScheduledEventIds,
        timedOutActivityTaskScheduledEventId(event),
      );
      state.activityScheduleToStartTimedOut =
        state.activityScheduleToStartTimedOut ||
        activityTaskTimedOutAsScheduleToStart(event);
      break;
  }
}

export function classifyWorkflowTimeoutHistory(
  history: unknown,
): WorkflowTimeoutHistoryClassification {
  const state: TimeoutHistoryState = {
    workflowTaskScheduled: false,
    workflowTaskStarted: false,
    activityScheduled: false,
    activityStarted: false,
    activityScheduleToStartTimedOut: false,
    scheduledWorkflowTaskEventIds: new Set<string>(),
    startedWorkflowTaskScheduledEventIds: new Set<string>(),
    timedOutWorkflowTaskScheduledEventIds: new Set<string>(),
    scheduledActivityEventIds: new Set<string>(),
    startedActivityScheduledEventIds: new Set<string>(),
    closedActivityScheduledEventIds: new Set<string>(),
    latestTimeout: undefined,
  };

  for (const event of historyEvents(history)) {
    recordHistoryEvent(state, event);
  }

  const pendingWorkflowTaskEventIds = pendingScheduledEventIds(
    state.scheduledWorkflowTaskEventIds,
    state.startedWorkflowTaskScheduledEventIds,
    state.timedOutWorkflowTaskScheduledEventIds,
  );
  const pendingActivityEventIds = pendingScheduledEventIds(
    state.scheduledActivityEventIds,
    state.startedActivityScheduledEventIds,
    state.closedActivityScheduledEventIds,
  );

  return {
    classification: state.latestTimeout ?? "unknown",
    workflowTaskScheduled: state.workflowTaskScheduled,
    workflowTaskStarted: state.workflowTaskStarted,
    workflowTaskScheduledButNotStarted: pendingWorkflowTaskEventIds.length > 0,
    activityScheduled: state.activityScheduled,
    activityStarted: state.activityStarted,
    activityScheduledButNotStarted: pendingActivityEventIds.length > 0,
    activityScheduleToStartTimedOut: state.activityScheduleToStartTimedOut,
  };
}

function pendingScheduledEventIds(
  scheduledEventIds: ReadonlySet<string>,
  startedEventIds: ReadonlySet<string>,
  closedEventIds: ReadonlySet<string>,
): readonly string[] {
  return [...scheduledEventIds].filter((id) =>
    isUnclosedScheduledEvent(id, startedEventIds, closedEventIds),
  );
}
