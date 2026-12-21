import { defaultPayloadConverter } from "@temporalio/common";
import type { temporal } from "@temporalio/proto";
import { z } from "zod";

type HistoryEvent = temporal.api.history.v1.IHistoryEvent;

export const LEASE_ACTIVITY = "renewDeliveryLease";
export const FINISH_ACTIVITY = "finishDelivery";
const STEP_ACTIVITY = "runDeliveryModelPlatformStep";

const LEASE_INPUT = z.tuple([z.string()]);
const FINISH_INPUT = z.tuple([
  z.string(),
  z.object({ status: z.literal("failed") }),
]);

export type ClosingActivityFailure = {
  closedEventId: string;
  scheduledEventId: string;
  startedEventId: string;
  activityId: string;
  activityType: string;
  message: string;
};

function parseRequestId(message: string, prefix: string): string | null {
  if (!message.startsWith(prefix) || !message.endsWith(")")) return null;
  const parsed = z.uuid().safeParse(message.slice(prefix.length, -1));
  return parsed.success ? parsed.data : null;
}

function leaseLapsePrefix(deploymentId: string): string {
  return `Delivery API deployments/${encodeURIComponent(deploymentId)}/lease returned HTTP 409 CONFLICT: The deployment's lease lapsed; it is no longer provably owned and ends in recovery (D7) (request `;
}

function immutableFinishPrefix(deploymentId: string): string {
  return `Delivery API deployments/${encodeURIComponent(deploymentId)}/finish returned HTTP 409 CONFLICT: Deployment result is immutable (request `;
}

function decodedPayloads(
  event: HistoryEvent | undefined,
): unknown[] | undefined {
  return event?.activityTaskScheduledEventAttributes?.input?.payloads?.map(
    (payload) => defaultPayloadConverter.fromPayload(payload),
  );
}

function isLeaseLapseForDeployment(
  events: HistoryEvent[],
  rawId: string,
  deploymentId: string,
): boolean {
  const scheduled = events.find((entry) => entry.eventId?.toString() === rawId);
  if (
    scheduled?.activityTaskScheduledEventAttributes?.activityType?.name !==
    LEASE_ACTIVITY
  )
    return false;
  const parsedInput = LEASE_INPUT.safeParse(decodedPayloads(scheduled));
  return parsedInput.success && parsedInput.data[0] === deploymentId;
}

function findFailedLeaseLapse(
  events: HistoryEvent[],
  deploymentId: string,
  beforeEventId: number,
): number | null {
  const prefix = leaseLapsePrefix(deploymentId);
  for (const event of events) {
    const failed = event.activityTaskFailedEventAttributes;
    const rawId = failed?.scheduledEventId?.toString();
    const message = failed?.failure?.message;
    if (rawId === undefined || message == null) continue;
    const scheduledId = Number(rawId);
    if (
      scheduledId < beforeEventId &&
      parseRequestId(message, prefix) !== null &&
      isLeaseLapseForDeployment(events, rawId, deploymentId)
    )
      return scheduledId;
  }
  return null;
}

function proveFinishAfterLeaseLapse(
  events: HistoryEvent[],
  scheduled: HistoryEvent | undefined,
  close: ClosingActivityFailure,
  deploymentId: string,
): { leaseScheduledId: number; requestId: string } {
  const parsedFinish = FINISH_INPUT.safeParse(decodedPayloads(scheduled));
  if (!parsedFinish.success || parsedFinish.data[0] !== deploymentId)
    throw new Error(
      "Closing finishDelivery lacks the exact failed deployment input",
    );
  const requestId = parseRequestId(
    close.message,
    immutableFinishPrefix(deploymentId),
  );
  if (requestId === null)
    throw new Error(
      "Approval wait failure lacks its exact Delivery API refusal",
    );
  const leaseScheduledId = findFailedLeaseLapse(
    events,
    deploymentId,
    Number(close.scheduledEventId),
  );
  if (leaseScheduledId === null)
    throw new Error(
      "Native Workflow did not close after a lease lapse during approval wait",
    );
  return { leaseScheduledId, requestId };
}

function proveDirectLeaseLapse(
  scheduled: HistoryEvent | undefined,
  close: ClosingActivityFailure,
  deploymentId: string,
): { leaseScheduledId: number; requestId: string } {
  const parsedLease = LEASE_INPUT.safeParse(decodedPayloads(scheduled));
  if (!parsedLease.success || parsedLease.data[0] !== deploymentId)
    throw new Error(
      "Closing renewDeliveryLease lacks the exact deployment input",
    );
  const requestId = parseRequestId(
    close.message,
    leaseLapsePrefix(deploymentId),
  );
  if (requestId === null)
    throw new Error(
      "Approval wait failure lacks its exact Delivery API refusal",
    );
  return { leaseScheduledId: Number(close.scheduledEventId), requestId };
}

function requireNoStepAfterLeaseLapse(
  events: HistoryEvent[],
  leaseScheduledId: number,
  approvalEventIds: ReadonlySet<string>,
) {
  const hasPriorApproval = [...approvalEventIds].some(
    (id) => Number(id) < leaseScheduledId,
  );
  if (!hasPriorApproval)
    throw new Error("Native Workflow failure was outside its approval wait");
  const hasLaterStep = events.some(
    (event) =>
      event.activityTaskScheduledEventAttributes?.activityType?.name ===
        STEP_ACTIVITY &&
      event.eventId != null &&
      Number(event.eventId.toString()) > leaseScheduledId,
  );
  if (hasLaterStep)
    throw new Error("Native Workflow scheduled a step after lease lapse");
}

/**
 * Proves an approval-wait Workflow closed after its lease lapsed during
 * `step-approve` (either directly on `renewDeliveryLease` 409 CONFLICT, or on
 * `finishDelivery` 409 CONFLICT after dispatch repair already marked the
 * deployment failed), with at least one `step-approve` scheduled before the
 * lease lapse and zero platform steps scheduled after it.
 */
export function proveLeaseLapseApprovalClose(
  events: HistoryEvent[],
  close: ClosingActivityFailure,
  deploymentId: string,
  approvalEventIds: ReadonlySet<string>,
): string {
  const scheduled = events.find(
    (entry) => entry.eventId?.toString() === close.scheduledEventId,
  );
  const { leaseScheduledId, requestId } =
    close.activityType === FINISH_ACTIVITY
      ? proveFinishAfterLeaseLapse(events, scheduled, close, deploymentId)
      : proveDirectLeaseLapse(scheduled, close, deploymentId);
  requireNoStepAfterLeaseLapse(events, leaseScheduledId, approvalEventIds);
  return requestId;
}
