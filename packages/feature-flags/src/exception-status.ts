/**
 * Bounded lifecycle statuses explaining why a boolean flag is default-off or
 * targeted in a specific environment. Kept dependency-free so browser UIs,
 * schemas, metrics, and CLI commands share one source of truth.
 */
export const DEFAULT_OFF_EXCEPTION_STATUSES = [
  "implementing",
  "product_review",
  "rollout_gated",
  "beta_only",
  "parked",
  "entitlement",
  "no_deployed_consumer",
] as const;

export type DefaultOffExceptionStatus =
  (typeof DEFAULT_OFF_EXCEPTION_STATUSES)[number];

/**
 * Statuses whose overdue `reviewBy` fires `FeatureFlagExceptionReviewOverdue`
 * and counts toward the Hub Ops overdue KPI.
 */
export const ALERTING_EXCEPTION_STATUSES = [
  "implementing",
  "rollout_gated",
] as const satisfies readonly DefaultOffExceptionStatus[];

export type AlertingExceptionStatus =
  (typeof ALERTING_EXCEPTION_STATUSES)[number];

const ALERTING_STATUS_SET: ReadonlySet<DefaultOffExceptionStatus> = new Set(
  ALERTING_EXCEPTION_STATUSES,
);

export function isAlertingExceptionStatus(
  status: DefaultOffExceptionStatus,
): boolean {
  return ALERTING_STATUS_SET.has(status);
}

/** True when an exception has a `reviewBy` deadline that triggers overdue alerts. */
export function isAlertingException(exception: {
  readonly status: DefaultOffExceptionStatus;
  readonly reviewBy?: string | undefined;
}): boolean {
  return (
    exception.reviewBy !== undefined &&
    isAlertingExceptionStatus(exception.status)
  );
}
