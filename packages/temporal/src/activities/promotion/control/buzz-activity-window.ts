import type { WorkflowHandle } from "@temporalio/client";

type History = Awaited<ReturnType<WorkflowHandle["fetchHistory"]>>;
type HistoryEvent = NonNullable<History["events"]>[number];

export type BuzzActivityWindow = {
  startedAt: string;
  completedAt: string;
  workflowClosedAt: string;
};

function timestamp(event: HistoryEvent): string {
  const time = event.eventTime;
  const seconds = Number(time?.seconds ?? Number.NaN);
  const nanos = time?.nanos ?? 0;
  if (
    !Number.isSafeInteger(seconds) ||
    !Number.isInteger(nanos) ||
    nanos < 0 ||
    nanos >= 1_000_000_000
  ) {
    throw new Error("Buzz history event has an invalid timestamp");
  }
  return new Date(seconds * 1000 + Math.floor(nanos / 1_000_000)).toISOString();
}

function oneActivityEvent(
  matches: HistoryEvent[],
  description: string,
): HistoryEvent {
  const [event] = matches;
  if (event === undefined || matches.length !== 1) {
    throw new Error(`Buzz history needs one ${description}`);
  }
  return event;
}

function eventId(event: HistoryEvent): string {
  const id = String(event.eventId ?? "");
  if (!/^[1-9]\d*$/.test(id)) {
    throw new Error("Buzz history event has an invalid event ID");
  }
  return id;
}

/** Use the Activity that actually completed in this pinned native run. */
export function readBuzzActivityWindow(history: History): BuzzActivityWindow {
  const events = history.events ?? [];
  const scheduledEvent = oneActivityEvent(
    events.filter(
      (event) =>
        event.activityTaskScheduledEventAttributes?.activityType?.name ===
        "executePromotion",
    ),
    "scheduled executePromotion Activity",
  );
  const scheduledId = eventId(scheduledEvent);

  const startEvent = oneActivityEvent(
    events.filter(
      (event) =>
        String(
          event.activityTaskStartedEventAttributes?.scheduledEventId ?? "",
        ) === scheduledId,
    ),
    "start for the scheduled Activity",
  );
  const startedId = eventId(startEvent);

  const completion = oneActivityEvent(
    events.filter(
      (event) =>
        String(
          event.activityTaskCompletedEventAttributes?.scheduledEventId ?? "",
        ) === scheduledId,
    ),
    "completion for the scheduled Activity",
  );
  const workflowClose = events.at(-1);
  if (
    String(
      completion.activityTaskCompletedEventAttributes?.startedEventId ?? "",
    ) !== startedId ||
    workflowClose?.workflowExecutionCompletedEventAttributes == null ||
    events.indexOf(scheduledEvent) >= events.indexOf(startEvent) ||
    events.indexOf(startEvent) >= events.indexOf(completion) ||
    events.indexOf(completion) >= events.length - 1
  ) {
    throw new Error(
      "Buzz history needs the matching Activity and Workflow completions",
    );
  }

  const startedAt = timestamp(startEvent);
  const completedAt = timestamp(completion);
  const workflowClosedAt = timestamp(workflowClose);
  if (
    Date.parse(timestamp(scheduledEvent)) > Date.parse(startedAt) ||
    Date.parse(startedAt) >= Date.parse(completedAt) ||
    Date.parse(completedAt) > Date.parse(workflowClosedAt)
  ) {
    throw new Error("Buzz Activity history is out of timestamp order");
  }
  return { startedAt, completedAt, workflowClosedAt };
}
