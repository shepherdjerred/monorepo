import { defaultPayloadConverter } from "@temporalio/common";
import { temporal } from "@temporalio/proto";
import { describe, expect, it } from "vitest";
import { proveApprovalWaitHistory } from "./approval-wait.ts";

const id = "deployment/1";
const runId = "11111111-1111-4111-8111-111111111111";
const requestId = "3ca12bfc-3f53-47f7-a12f-cb88ca99d17f";
const activity = { name: "runDeliveryModelPlatformStep" };
const refusal = {
  message: `Delivery API deployments/deployment%2F1 returned HTTP 500 INTERNAL: Delivery request failed (request ${requestId})`,
};
type HistoryEvent = temporal.api.history.v1.IHistoryEvent;
const eventNumber = (eventId: number) =>
  temporal.api.history.v1.HistoryEvent.fromObject({ eventId }).eventId;
const params = (...args: unknown[]) => ({
  payloads: args.map((arg) => defaultPayloadConverter.toPayload(arg)),
});

function step(eventId: number, key: string): HistoryEvent {
  return {
    eventId: eventNumber(eventId),
    activityTaskScheduledEventAttributes: {
      activityType: activity,
      activityId: String(eventId),
      input: params(id, key),
    },
  };
}

function history(): HistoryEvent[] {
  return [
    {
      eventId: eventNumber(1),
      workflowExecutionStartedEventAttributes: {
        workflowType: { name: "deliveryDeploymentWorkflow" },
        taskQueue: { name: "delivery-workflows" },
        originalExecutionRunId: runId,
        input: params({ deploymentId: id }),
      },
    },
    step(2, "step-approve"),
    {
      eventId: eventNumber(4),
      activityTaskCompletedEventAttributes: {
        scheduledEventId: eventNumber(2),
        result: params({ waiting: true }),
      },
    },
    step(5, "step-approve"),
    {
      eventId: eventNumber(6),
      activityTaskStartedEventAttributes: { scheduledEventId: eventNumber(5) },
    },
    {
      eventId: eventNumber(7),
      activityTaskFailedEventAttributes: {
        scheduledEventId: eventNumber(5),
        startedEventId: eventNumber(6),
        failure: refusal,
      },
    },
    {
      eventId: eventNumber(8),
      workflowExecutionFailedEventAttributes: {
        failure: {
          activityFailureInfo: {
            activityId: "5",
            activityType: activity,
            scheduledEventId: eventNumber(5),
            startedEventId: eventNumber(6),
          },
          cause: refusal,
        },
      },
    },
  ];
}

function addHistoryHeader(
  events: HistoryEvent[],
  keys: readonly [string, Uint8Array][],
) {
  const started = events[0]?.workflowExecutionStartedEventAttributes;
  if (started == null) throw new Error("Expected the fixture's start event");
  started.header = {
    fields: Object.fromEntries(keys.map(([key, data]) => [key, { data }])),
  };
  return events;
}

function historyDigest(events: HistoryEvent[]): string {
  return proveApprovalWaitHistory({ events }, id, runId).historySha256;
}

describe("native failed approval-wait history", () => {
  it("binds the exact closed run, activity events and Delivery refusal", () => {
    const proof = proveApprovalWaitHistory({ events: history() }, id, runId);
    expect(proof).toMatchObject({
      workflowId: `delivery/${id}`,
      runId,
      requestId,
      scheduledEventId: "5",
      failedEventId: "7",
      closedEventId: "8",
    });
    expect(proof.historySha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(proveApprovalWaitHistory({ events: history() }, id, runId)).toEqual(
      proof,
    );
  });

  it("keeps the whole native history stable across protobuf map order changes", () => {
    const entries: [string, Uint8Array][] = [
      ["e\u{301}", Uint8Array.of(0, 240, 255)],
      ["é", Uint8Array.of(128, 3)],
    ];
    const ordered = addHistoryHeader(history(), entries);
    const permuted = addHistoryHeader(history(), entries.toReversed());
    const changed = addHistoryHeader(history(), [
      ["e\u{301}", Uint8Array.of(0, 240, 254)],
      ["é", Uint8Array.of(128, 3)],
    ]);
    expect(historyDigest(ordered)).toBe(historyDigest(permuted));
    expect(historyDigest(ordered)).not.toBe(historyDigest(changed));
    const reorderedEvents = [...ordered];
    reorderedEvents.splice(1, 0, ...reorderedEvents.splice(2, 1));
    expect(historyDigest(ordered)).not.toBe(historyDigest(reorderedEvents));
  });

  it("refuses a different run, disconnected close, or wrong step", () => {
    const events = history();
    const prove = () => proveApprovalWaitHistory({ events }, id, runId);
    expect(() => proveApprovalWaitHistory({ events }, id, requestId)).toThrow(
      "exact approval wait",
    );
    events.splice(3, 1, step(5, "step-plan"));
    expect(prove).toThrow("outside its approval wait");
    events.splice(3, 1, step(9, "step-approve"));
    expect(prove).toThrow("does not match");
  });

  it("refuses any native apply scheduling or completed approval", () => {
    const events = history();
    const prove = () => proveApprovalWaitHistory({ events }, id, runId);
    events.splice(-1, 0, step(9, "step-apply"));
    expect(prove).toThrow("possible apply activity");
    events.splice(-2, 1);
    events.splice(2, 1, {
      eventId: eventNumber(4),
      activityTaskCompletedEventAttributes: {
        scheduledEventId: eventNumber(2),
        result: params({ waiting: false }),
      },
    });
    expect(prove).toThrow("completed outside its wait");
  });

  it("proves a workflow closed on finishDelivery 409 after renewDeliveryLease lapsed during approval wait", () => {
    const leaseRequestId = "2124ae50-b5f6-4107-8078-e99bce5c759e";
    const finishRequestId = "ff3ab21e-2f69-45a8-8d19-dccb855afaa6";
    const leaseRefusal = {
      message: `Delivery API deployments/deployment%2F1/lease returned HTTP 409 CONFLICT: The deployment's lease lapsed; it is no longer provably owned and ends in recovery (D7) (request ${leaseRequestId})`,
    };
    const finishRefusal = {
      message: `Delivery API deployments/deployment%2F1/finish returned HTTP 409 CONFLICT: Deployment result is immutable (request ${finishRequestId})`,
    };
    const leaseHistory: HistoryEvent[] = [
      history()[0]!,
      step(2, "step-plan"),
      step(3, "step-approve"),
      {
        eventId: eventNumber(4),
        activityTaskCompletedEventAttributes: {
          scheduledEventId: eventNumber(3),
          result: params({ waiting: true }),
        },
      },
      {
        eventId: eventNumber(5),
        activityTaskScheduledEventAttributes: {
          activityType: { name: "renewDeliveryLease" },
          activityId: "5",
          input: params(id),
        },
      },
      {
        eventId: eventNumber(6),
        activityTaskStartedEventAttributes: {
          scheduledEventId: eventNumber(5),
        },
      },
      {
        eventId: eventNumber(7),
        activityTaskFailedEventAttributes: {
          scheduledEventId: eventNumber(5),
          startedEventId: eventNumber(6),
          failure: leaseRefusal,
        },
      },
      {
        eventId: eventNumber(10),
        activityTaskScheduledEventAttributes: {
          activityType: { name: "finishDelivery" },
          activityId: "10",
          input: params(id, { status: "failed", evidence: [] }),
        },
      },
      {
        eventId: eventNumber(11),
        activityTaskStartedEventAttributes: {
          scheduledEventId: eventNumber(10),
        },
      },
      {
        eventId: eventNumber(12),
        activityTaskFailedEventAttributes: {
          scheduledEventId: eventNumber(10),
          startedEventId: eventNumber(11),
          failure: finishRefusal,
        },
      },
      {
        eventId: eventNumber(13),
        workflowExecutionFailedEventAttributes: {
          failure: {
            activityFailureInfo: {
              activityId: "10",
              activityType: { name: "finishDelivery" },
              scheduledEventId: eventNumber(10),
              startedEventId: eventNumber(11),
            },
            cause: finishRefusal,
          },
        },
      },
    ];
    const proof = proveApprovalWaitHistory({ events: leaseHistory }, id, runId);
    expect(proof).toMatchObject({
      workflowId: `delivery/${id}`,
      runId,
      requestId: finishRequestId,
      scheduledEventId: "10",
      failedEventId: "12",
      closedEventId: "13",
    });

    const withoutLease = leaseHistory.filter(
      (e) => !["5", "6", "7"].includes(e.eventId?.toString() ?? ""),
    );
    expect(() =>
      proveApprovalWaitHistory({ events: withoutLease }, id, runId),
    ).toThrow("after a lease lapse");

    const withPostLeaseStep = [
      ...leaseHistory.slice(0, 7),
      step(8, "step-approve"),
      ...leaseHistory.slice(7),
    ];
    expect(() =>
      proveApprovalWaitHistory({ events: withPostLeaseStep }, id, runId),
    ).toThrow("step after lease lapse");
  });
});
