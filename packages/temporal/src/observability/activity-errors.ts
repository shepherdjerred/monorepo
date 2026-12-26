import * as Sentry from "@sentry/bun";
import {
  createActivityErrorInterceptor as createSharedActivityErrorInterceptor,
  currentActivityTags as readSharedActivityTags,
  markActivityReported as markSharedActivityReported,
  reportActivityFailure as reportSharedActivityFailure,
  withoutActivityTags as runWithoutSharedActivityTags,
  type ActivityInfo,
  type ActivityTags,
  type ReportActivityError,
} from "@shepherdjerred/temporal-observability/activity-errors";
import type { ActivityInterceptorsFactory } from "@temporalio/worker";
import { HA_ENTITY_NOT_FOUND_ERROR_TYPE } from "#shared/infra/ha-errors.ts";

const EXPECTED_HANDLED_APPLICATION_FAILURE_TYPES: ReadonlySet<string> = new Set(
  [HA_ENTITY_NOT_FOUND_ERROR_TYPE],
);

/** Identifies the running Activity on every event it reports. */
export function currentActivityTags(): ActivityTags {
  return readSharedActivityTags();
}

/** For an Activity that reports about other Workflows than its own. */
export function withoutActivityTags(report: () => void): void {
  runWithoutSharedActivityTags(report);
}

export function markActivityReported(error: unknown): void {
  markSharedActivityReported(error);
}

export function captureActivityException(error: unknown): void {
  markSharedActivityReported(error);
  Sentry.captureException(error);
}

/** Report an exhausted Activity once while preserving retry semantics. */
export function createActivityErrorInterceptor(
  report: ReportActivityError,
): ActivityInterceptorsFactory {
  return createSharedActivityErrorInterceptor(report, {
    expectedFailureTypes: EXPECTED_HANDLED_APPLICATION_FAILURE_TYPES,
  });
}

export async function reportActivityFailure(
  info: ActivityInfo,
  report: ReportActivityError,
  operation: () => Promise<unknown>,
): Promise<unknown> {
  return await reportSharedActivityFailure(info, report, operation, {
    expectedFailureTypes: EXPECTED_HANDLED_APPLICATION_FAILURE_TYPES,
  });
}

export const activityErrorInterceptor = createActivityErrorInterceptor(
  (error, { tags, fingerprint }) => {
    Sentry.captureException(error, { level: "error", tags, fingerprint });
  },
);
