import { ActivityFailure } from "@temporalio/common";
import { deprecatePatch } from "@temporalio/workflow";

/** Keep a delivery outage from becoming a second, false collection report. */
export function rethrowReportDeliveryFailure(error: unknown): void {
  if (
    error instanceof ActivityFailure &&
    error.activityType === "deliverActivityReport"
  ) {
    deprecatePatch("report-delivery-error-is-not-collection-failure-v1");
    throw error;
  }
}
