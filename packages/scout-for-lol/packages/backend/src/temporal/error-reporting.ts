import * as Sentry from "@sentry/bun";
import {
  reportingOptionsFromEnv,
  resolveErrorsDsn,
  type ErrorContext,
} from "@shepherdjerred/bugsink-config/server";
import {
  createActivityErrorInterceptor,
  currentActivityTags,
  type ReportActivityError,
} from "@shepherdjerred/temporal-observability/activity-errors";
import { isRetryableAttemptOneRiot429 } from "#src/league/api/client/errors.ts";

/** Report an exhausted or non-retryable Scout Activity failure to Errors. */
export const reportScoutActivityError: ReportActivityError = (
  error,
  { tags, fingerprint },
) => {
  if (
    isRetryableAttemptOneRiot429(
      error,
      tags["attempt"] ?? currentActivityTags()["attempt"],
    )
  ) {
    return;
  }
  Sentry.captureException(error, {
    level: "error",
    tags: { component: "scout-temporal-activity", ...tags },
    fingerprint,
  });
};

/**
 * Shared Temporal Activity error interceptor for Scout's embedded and
 * competition Activity workers. Reports exhausted or non-retryable Activity
 * failures once with workflow/activity identity tags and stable fingerprints.
 */
export const scoutActivityErrorInterceptor = createActivityErrorInterceptor(
  reportScoutActivityError,
);

/**
 * Initialize Errors reporting for Scout's standalone workflow worker process.
 * Returns `true` when an Errors DSN is configured and the SDK was initialized.
 */
export function initScoutWorkflowWorkerErrors(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
  environment?: string,
): boolean {
  const dsn = resolveErrorsDsn(env);
  if (dsn === undefined) return false;
  Sentry.init(
    reportingOptionsFromEnv(
      env,
      environment ?? env["ENVIRONMENT"] ?? "production",
    ),
  );
  return true;
}

/** Report a fatal workflow-worker startup or runtime failure and flush it. */
export async function reportScoutWorkflowWorkerFailure(
  error: unknown,
  context: ErrorContext = {},
): Promise<void> {
  Sentry.captureException(error, {
    level: "error",
    tags: {
      component: "scout-workflow-worker",
      operation: "workflow-worker.run",
      ...context,
    },
  });
  await Sentry.flush(2000);
}
