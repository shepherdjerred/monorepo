import type { Severity } from "@shepherdjerred/console-ui";
import {
  DEFAULT_OFF_EXCEPTION_STATUSES,
  isAlertingException,
  type DefaultOffExceptionStatus,
} from "@shepherdjerred/feature-flags/exception-status.ts";
import type { FlagsExceptionMetadata } from "@shepherdjerred/feature-flags/flags-wire.ts";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import type { FlagExceptionItem } from "@shepherdjerred/flags/client/management-api.ts";
import { searchSuffix } from "@shepherdjerred/flags/client/model.ts";

export type ReviewStatusFilter =
  | "actionable"
  | "all"
  | DefaultOffExceptionStatus;

export type DeploymentStatusFilter =
  | "all"
  | "with_exception"
  | "actionable"
  | DefaultOffExceptionStatus;

export type RolloutStateDisplay = {
  readonly label: string;
  readonly severity: Severity;
};

export type ReviewCounts = {
  readonly actionable: number;
  readonly overdue: number;
  readonly byStatus: Readonly<Record<DefaultOffExceptionStatus, number>>;
};

export const EXCEPTION_STATUS_LABEL: Readonly<
  Record<DefaultOffExceptionStatus, string>
> = {
  product_review: "Product review",
  implementing: "Implementing",
  rollout_gated: "Rollout gated",
  beta_only: "Beta only",
  parked: "Parked",
  entitlement: "Entitlement",
  no_deployed_consumer: "No deployed consumer",
};

export const EXCEPTION_STATUS_SEVERITY: Readonly<
  Record<DefaultOffExceptionStatus, Severity>
> = {
  product_review: "warning",
  implementing: "info",
  rollout_gated: "info",
  beta_only: "info",
  parked: "unknown",
  entitlement: "unknown",
  no_deployed_consumer: "unknown",
};

/** Display order for status filter options and tie-breaking on `/review`. */
export const EXCEPTION_STATUS_ORDER: readonly DefaultOffExceptionStatus[] = [
  "product_review",
  "implementing",
  "rollout_gated",
  "beta_only",
  "parked",
  "entitlement",
  "no_deployed_consumer",
];

const STATUS_RANK: Readonly<Record<DefaultOffExceptionStatus, number>> = {
  product_review: 0,
  implementing: 1,
  rollout_gated: 2,
  beta_only: 3,
  parked: 4,
  entitlement: 5,
  no_deployed_consumer: 6,
};

export const ROLLOUT_STATE_DISPLAY: Readonly<
  Record<FlagExceptionItem["liveState"], RolloutStateDisplay>
> = {
  on: { label: "On", severity: "ok" },
  off: { label: "Off", severity: "unknown" },
  targeted: { label: "Targeted", severity: "info" },
  partial: { label: "Partial", severity: "info" },
  missing: { label: "Missing", severity: "warning" },
  invalid: { label: "Invalid", severity: "error" },
};

const REVIEW_FILTER_MAP: ReadonlyMap<string, ReviewStatusFilter> = new Map<
  string,
  ReviewStatusFilter
>([
  ["actionable", "actionable"],
  ["all", "all"],
  ...DEFAULT_OFF_EXCEPTION_STATUSES.map((status) => [status, status] as const),
]);

const DEPLOYMENT_FILTER_MAP: ReadonlyMap<string, DeploymentStatusFilter> =
  new Map<string, DeploymentStatusFilter>([
    ["all", "all"],
    ["with_exception", "with_exception"],
    ["actionable", "actionable"],
    ...DEFAULT_OFF_EXCEPTION_STATUSES.map(
      (status) => [status, status] as const,
    ),
  ]);

/** Today's UTC date (`YYYY-MM-DD`) for comparing against `reviewBy`. */
export function utcToday(now: Date = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/**
 * True when an exception has an alerting status (`implementing` or
 * `rollout_gated`) whose `reviewBy` deadline is before `today` (UTC `YYYY-MM-DD`).
 */
export function isOverdueException(
  exception: FlagsExceptionMetadata,
  today: string = utcToday(),
): boolean {
  return (
    isAlertingException(exception) &&
    exception.reviewBy !== undefined &&
    exception.reviewBy < today
  );
}

/** True when an exception needs review now: awaiting product review or alerting overdue. */
export function isActionableException(
  exception: FlagsExceptionMetadata,
  today: string = utcToday(),
): boolean {
  return (
    exception.status === "product_review" ||
    isOverdueException(exception, today)
  );
}

/** Chip/badge severity for an exception, escalating to `error` when alerting overdue. */
export function exceptionSeverity(
  exception: FlagsExceptionMetadata,
  today: string = utcToday(),
): Severity {
  return isOverdueException(exception, today)
    ? "error"
    : EXCEPTION_STATUS_SEVERITY[exception.status];
}

export function trackerIssueUrl(issue: string): string {
  return `${APP_HOSTS.tracker}/issues/${encodeURIComponent(issue)}`;
}

export function hubExperimentUrl(experimentId: string): string {
  return `${APP_HOSTS.hub}/experiments/${encodeURIComponent(experimentId)}`;
}

/** Returns `value` when it is an http(s) URL without whitespace; otherwise undefined. */
export function httpUrlOrUndefined(value: string): string | undefined {
  const trimmed = value.trim();
  if (!/^https?:\/\/\S+$/u.test(trimmed)) return undefined;
  return URL.canParse(trimmed) ? trimmed : undefined;
}

/** Count of actionable exceptions (`product_review` + alerting overdue), for the sidebar badge. */
export function actionableCount(
  items: readonly FlagExceptionItem[],
  today: string = utcToday(),
): number {
  let count = 0;
  for (const item of items) {
    if (isActionableException(item.exception, today)) count += 1;
  }
  return count;
}

/** Aggregate counts for the `/review` figure strip and status filter menu. */
export function reviewCounts(
  items: readonly FlagExceptionItem[],
  today: string = utcToday(),
): ReviewCounts {
  const byStatus: Record<DefaultOffExceptionStatus, number> = {
    implementing: 0,
    product_review: 0,
    rollout_gated: 0,
    beta_only: 0,
    parked: 0,
    entitlement: 0,
    no_deployed_consumer: 0,
  };
  let actionable = 0;
  let overdue = 0;
  for (const item of items) {
    byStatus[item.exception.status] += 1;
    if (isOverdueException(item.exception, today)) overdue += 1;
    if (isActionableException(item.exception, today)) actionable += 1;
  }
  return { actionable, overdue, byStatus };
}

export function parseReviewStatusFilter(
  value: string | undefined,
): ReviewStatusFilter {
  if (value === undefined) return "actionable";
  return REVIEW_FILTER_MAP.get(value) ?? "actionable";
}

export function parseDeploymentStatusFilter(
  value: string | undefined,
): DeploymentStatusFilter {
  if (value === undefined) return "all";
  return DEPLOYMENT_FILTER_MAP.get(value) ?? "all";
}

/** Searchable text assembled from an exception's status and metadata fields. */
export function exceptionSearchText(exception: FlagsExceptionMetadata): string {
  return [
    exception.status,
    EXCEPTION_STATUS_LABEL[exception.status],
    exception.reason,
    exception.whereToTest,
    exception.enableWhen,
    exception.issue,
    exception.experimentId,
    exception.reviewBy,
  ]
    .filter((part): boolean => part !== undefined)
    .join(" ");
}

/** The search suffix for deployment links, preserving `?q=` and any non-default `?status=`. */
export function deploymentSearchSuffix(query: string, status?: string): string {
  if (status === undefined || status === "all" || status.length === 0) {
    return searchSuffix(query);
  }
  const needle = query.trim();
  const parts = [
    ...(needle.length === 0 ? [] : [`q=${encodeURIComponent(needle)}`]),
    `status=${encodeURIComponent(status)}`,
  ];
  return `?${parts.join("&")}`;
}

/** Whether an exception passes a deployment page's lifecycle status filter. */
export function matchesDeploymentStatusFilter(
  exception: FlagsExceptionMetadata | undefined,
  filter: DeploymentStatusFilter,
  today: string = utcToday(),
): boolean {
  if (filter === "all") return true;
  if (filter === "with_exception") return exception !== undefined;
  if (filter === "actionable") {
    return exception !== undefined && isActionableException(exception, today);
  }
  return exception?.status === filter;
}

function matchesReviewStatus(
  exception: FlagsExceptionMetadata,
  filter: ReviewStatusFilter,
  today: string,
): boolean {
  if (filter === "all") return true;
  if (filter === "actionable") return isActionableException(exception, today);
  return exception.status === filter;
}

function matchesReviewQuery(item: FlagExceptionItem, needle: string): boolean {
  if (needle.length === 0) return true;
  const haystack = [
    item.key,
    item.deployment,
    item.purpose,
    item.owner,
    item.liveState,
    item.betaState ?? "",
    exceptionSearchText(item.exception),
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(needle);
}

function compareReviewItems(
  left: FlagExceptionItem,
  right: FlagExceptionItem,
  today: string,
): number {
  const leftOverdue = isOverdueException(left.exception, today) ? 0 : 1;
  const rightOverdue = isOverdueException(right.exception, today) ? 0 : 1;
  if (leftOverdue !== rightOverdue) return leftOverdue - rightOverdue;
  if (leftOverdue === 0 && rightOverdue === 0) {
    const byDate = (left.exception.reviewBy ?? "").localeCompare(
      right.exception.reviewBy ?? "",
    );
    if (byDate !== 0) return byDate;
  }
  const byStatus =
    STATUS_RANK[left.exception.status] - STATUS_RANK[right.exception.status];
  if (byStatus !== 0) return byStatus;
  return (
    left.deployment.localeCompare(right.deployment) ||
    left.key.localeCompare(right.key)
  );
}

/** Filters and orders `/review` rows: overdue first, then product review, then status/deployment/key. */
export function filterReviewItems(
  items: readonly FlagExceptionItem[],
  options: {
    readonly status: ReviewStatusFilter;
    readonly deployment: string;
    readonly query: string;
    readonly today?: string | undefined;
  },
): FlagExceptionItem[] {
  const today = options.today ?? utcToday();
  const needle = options.query.trim().toLowerCase();
  return items
    .filter(
      (item) =>
        matchesReviewStatus(item.exception, options.status, today) &&
        (options.deployment === "all" ||
          options.deployment.length === 0 ||
          item.deployment === options.deployment) &&
        matchesReviewQuery(item, needle),
    )
    .toSorted((left, right) => compareReviewItems(left, right, today));
}

/** Unique deployment ids present in the exception list, sorted alphabetically. */
export function reviewDeployments(
  items: readonly FlagExceptionItem[],
): string[] {
  return [...new Set(items.map((item) => item.deployment))].toSorted((a, b) =>
    a.localeCompare(b),
  );
}
