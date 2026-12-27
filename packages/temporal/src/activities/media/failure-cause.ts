import type { ApplicationFailure } from "@temporalio/activity";
import { createActivityObservability } from "#activities/activity-observability.ts";
import {
  describeSafeCause,
  recordCause,
  recordedCause,
} from "@shepherdjerred/temporal-observability/activity-safe-cause";

const { jsonLog } = createActivityObservability("media-activity", "media");

/**
 * Keep a diagnosis of the error a media wrapper is about to replace. The
 * failure returned to Temporal is unchanged, so nothing new enters Workflow
 * history. Every attempt logs the class, code and code locations; the Activity
 * interceptor reports the original error once, for the exhausted Activity.
 */
export function withSafeCause(
  failure: ApplicationFailure,
  error: unknown,
): ApplicationFailure {
  // A nested wrapper already logged the original error.
  const recorded = recordedCause(error);
  const cause = recorded?.safe ?? describeSafeCause(error);
  recordCause(failure, recorded ?? { original: error, safe: cause });
  if (recorded === undefined) {
    jsonLog("warning", "Media Activity attempt failed", {
      failureType: failure.type,
      errorClass: cause.errorClass,
      errorCode: cause.errorCode,
      reason: cause.reason,
      errorStack: cause.stack,
      schemaPaths: cause.schemaPaths,
    });
  }
  return failure;
}
