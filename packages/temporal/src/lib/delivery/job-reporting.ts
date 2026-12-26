import { createHash } from "node:crypto";
import * as Sentry from "@sentry/bun";
import type {
  DeliveryJobReceipt,
  DeliveryJobRequest,
} from "#shared/delivery-job.ts";
import { markActivityReported } from "#observability/activity-errors.ts";

/** The failure's message holds the redacted end of the stage's log. */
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
    Sentry.captureException(failure, {
      event_id: eventId,
      captureContext: {
        level: "error",
        tags: {
          component: "delivery-stage-job",
          recipe,
          job: receipt.name,
          requestId: receipt.requestId,
        },
        fingerprint: ["delivery-stage-job", recipe],
      },
    });
  } catch {
    // Reporting must never alter Delivery's ownership or failure semantics.
  }
}
