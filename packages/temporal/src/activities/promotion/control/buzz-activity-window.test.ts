import { historyFromJSON } from "@temporalio/common/proto-utils";
import { describe, expect, it } from "vitest";
import { readBuzzActivityWindow } from "./buzz-activity-window.ts";

const scheduled = {
  eventId: "5",
  eventType: "EVENT_TYPE_ACTIVITY_TASK_SCHEDULED",
  eventTime: "2025-11-14T20:00:00.000Z",
  activityTaskScheduledEventAttributes: {
    activityType: { name: "executePromotion" },
  },
};
const started = {
  eventId: "6",
  eventType: "EVENT_TYPE_ACTIVITY_TASK_STARTED",
  eventTime: "2025-11-14T20:00:01.123456789Z",
  activityTaskStartedEventAttributes: { scheduledEventId: "5" },
};
const completed = {
  eventId: "7",
  eventType: "EVENT_TYPE_ACTIVITY_TASK_COMPLETED",
  eventTime: "2025-11-14T20:00:02.345999999Z",
  activityTaskCompletedEventAttributes: {
    scheduledEventId: "5",
    startedEventId: "6",
  },
};
const closed = {
  eventId: "11",
  eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_COMPLETED",
  eventTime: "2025-11-14T20:00:03.000Z",
  workflowExecutionCompletedEventAttributes: {},
};

function windowFromEvents(events: object[]) {
  return readBuzzActivityWindow(historyFromJSON({ events }));
}

describe("Buzz native Activity evidence window", () => {
  it("links the Activity events and returns their millisecond UTC timestamps", () => {
    expect(windowFromEvents([scheduled, started, completed, closed])).toEqual({
      startedAt: "2025-11-14T20:00:01.123Z",
      completedAt: "2025-11-14T20:00:02.345Z",
      workflowClosedAt: "2025-11-14T20:00:03.000Z",
    });
  });

  it("rejects multiple scheduled candidates", () => {
    expect(() =>
      windowFromEvents([
        scheduled,
        { ...scheduled, eventId: "4" },
        started,
        completed,
        closed,
      ]),
    ).toThrow("one scheduled executePromotion Activity");
  });

  it("rejects a completion with a different Activity or start ID", () => {
    for (const attributes of [
      { scheduledEventId: "4", startedEventId: "6" },
      { scheduledEventId: "5", startedEventId: "4" },
    ]) {
      const candidate = {
        ...completed,
        activityTaskCompletedEventAttributes: attributes,
      };
      expect(() =>
        windowFromEvents([scheduled, started, candidate, closed]),
      ).toThrow(/completion/);
    }
  });

  it("requires both Activity and Workflow completion", () => {
    expect(() => windowFromEvents([scheduled, started, closed])).toThrow(
      "completion for the scheduled Activity",
    );
    expect(() =>
      windowFromEvents([
        scheduled,
        started,
        completed,
        {
          eventId: "11",
          eventType: "EVENT_TYPE_WORKFLOW_EXECUTION_FAILED",
          workflowExecutionFailedEventAttributes: {},
        },
      ]),
    ).toThrow("matching Activity and Workflow completions");
  });

  it("rejects unordered Activity timestamps or events", () => {
    expect(() =>
      windowFromEvents([
        scheduled,
        started,
        { ...completed, eventTime: started.eventTime },
        closed,
      ]),
    ).toThrow("out of timestamp order");
    expect(() =>
      windowFromEvents([started, scheduled, completed, closed]),
    ).toThrow("matching Activity and Workflow completions");
  });
});
