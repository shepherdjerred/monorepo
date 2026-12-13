import { createHash } from "node:crypto";
import * as Sentry from "@sentry/bun";
import type {
  DeliveryJobReceipt,
  DeliveryJobRequest,
} from "#shared/delivery-job.ts";
import { markActivityReported } from "#observability/activity-errors.ts";

/** Only report the terminal state and validated recipe, never job input or logs. */
export function reportFailedDeliveryJob(
  receipt: DeliveryJobReceipt,
  recipe: DeliveryJobRequest["recipe"],
  failure: Error,
): void {
  const eventId = createHash("sha256")
    .update(`delivery-stage-job:${receipt.uid}`)
    .digest("hex")
    .slice(0, 32);
  try {
    markActivityReported(failure);
    Sentry.captureEvent({
      event_id: eventId,
      level: "error",
      message: "Delivery stage Job failed",
      tags: { component: "delivery-stage-job", recipe },
    });
  } catch {
    // Reporting must never alter Delivery's ownership or failure semantics.
  }
}
