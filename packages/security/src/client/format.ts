/**
 * Pure presentation helpers, label maps, and sorting rules for Security UI.
 */
import type { Severity } from "@shepherdjerred/console-ui";
import type { Loaded, QueryOutcome } from "@shepherdjerred/loaded/index.ts";
import type {
  InfiniteData,
  UseInfiniteQueryResult,
} from "@tanstack/react-query";
import {
  FINDING_STATUSES,
  isOpenFindingStatus,
  SECURITY_LANE_LABELS,
  type ActorInput,
  type ActorSummary,
  type ExposureLevel,
  type FindingSeverity,
  type FindingStatus,
  type FindingSummary,
  type PointStatus,
  type ReproductionStatus,
  type SecurityLane,
  type TileTone,
} from "#shared/contract.ts";

export const SEVERITY_LABEL: Readonly<Record<FindingSeverity, string>> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
  info: "Info",
};

export const SEVERITY_TONE: Readonly<Record<FindingSeverity, Severity>> = {
  critical: "error",
  high: "error",
  medium: "warning",
  low: "info",
  info: "unknown",
};

export const SEVERITY_RANK: Readonly<Record<FindingSeverity, number>> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
};

export const FINDING_STATUS_LABEL: Readonly<Record<FindingStatus, string>> = {
  open: "Open",
  in_progress: "In progress",
  fixed: "Fixed",
  accepted_risk: "Accepted risk",
  false_positive: "False positive",
};

export function findingStatusTone(status: FindingStatus): Severity {
  switch (status) {
    case "open": {
      return "error";
    }
    case "in_progress": {
      return "warning";
    }
    case "fixed": {
      return "ok";
    }
    case "accepted_risk": {
      return "info";
    }
    case "false_positive": {
      return "unknown";
    }
  }
}

export const POINT_STATUS_LABEL: Readonly<Record<PointStatus, string>> = {
  verified: "Verified",
  stale: "Stale",
  unverified: "Unverified",
};

export function pointStatusTone(status: PointStatus): Severity {
  switch (status) {
    case "verified": {
      return "ok";
    }
    case "stale": {
      return "warning";
    }
    case "unverified": {
      return "unknown";
    }
  }
}

export const EXPOSURE_LABEL: Readonly<Record<ExposureLevel, string>> = {
  public: "Public",
  tailnet: "Tailnet",
  internal: "Internal",
  local: "Local",
  unknown: "Unknown",
};

export function exposureTone(exposure: ExposureLevel): Severity {
  switch (exposure) {
    case "public": {
      return "error";
    }
    case "tailnet": {
      return "warning";
    }
    case "internal": {
      return "info";
    }
    case "local": {
      return "ok";
    }
    case "unknown": {
      return "unknown";
    }
  }
}

export const REPRO_STATUS_LABEL: Readonly<Record<ReproductionStatus, string>> =
  {
    ready: "Guide ready",
    partial: "Guide partial",
    none: "No guide",
  };

export function reproStatusTone(status: ReproductionStatus): Severity {
  switch (status) {
    case "ready": {
      return "ok";
    }
    case "partial": {
      return "warning";
    }
    case "none": {
      return "unknown";
    }
  }
}

export const TILE_TONE_LABEL: Readonly<Record<TileTone, string>> = {
  verified: "Fully verified",
  unverified: "Unverified",
  stale: "Stale",
  high_critical: "High/critical finding",
  medium: "Medium finding",
};

export function laneLabel(lane: SecurityLane): string {
  return SECURITY_LANE_LABELS[lane];
}

export function scanKindLabel(kind: string): string {
  switch (kind) {
    case "full": {
      return "Full audit";
    }
    case "incremental": {
      return "Incremental";
    }
    case "pr": {
      return "PR review";
    }
    case "targeted": {
      return "Targeted";
    }
    case "custom": {
      return "Custom";
    }
    default: {
      return kind;
    }
  }
}

const MAX_ACTOR_TAG_LENGTH = 12;

export function actorLabel(actor: ActorSummary | ActorInput): string {
  const { kind, name, key, metadata } = actor;
  if (kind === "human" || kind === "system") return name;
  const branch = metadata?.branch;
  if (branch !== undefined) return `${name} · ${branch}`;
  const rawTag = key.slice(key.indexOf(":") + 1);
  const tag =
    rawTag.length > MAX_ACTOR_TAG_LENGTH
      ? `${rawTag.slice(0, MAX_ACTOR_TAG_LENGTH)}…`
      : rawTag;
  return `${name} · ${tag}`;
}

export function shortCommit(commit: string | null): string | null {
  if (commit === null || commit.trim() === "") return null;
  return commit.length > 10 ? commit.slice(0, 10) : commit;
}

export function formatPointLocation(
  filePath: string,
  symbol: string | null,
  lineStart: number | null,
  lineEnd: number | null,
): string {
  const lines =
    lineStart === null
      ? ""
      : lineEnd !== null && lineEnd !== lineStart
        ? `:${String(lineStart)}-${String(lineEnd)}`
        : `:${String(lineStart)}`;
  const sym = symbol === null ? "" : ` (${symbol})`;
  return `${filePath}${lines}${sym}`;
}

export function formatCoverage(percent: number): string {
  return `${String(Math.round(percent))}%`;
}

export function editableStatuses(current?: FindingStatus) {
  return FINDING_STATUSES.filter(
    (status) =>
      status === current ||
      (status !== "accepted_risk" && status !== "false_positive"),
  );
}

function reviewDue(until: string | null, now: number) {
  return until !== null && Date.parse(until) > now ? "later" : "review";
}

export function disposition(finding: FindingSummary, now: number) {
  if (finding.decisionStale === true) return "review";
  if (finding.archived === true || !isOpenFindingStatus(finding.status))
    return "closed";
  if (finding.reassessmentRequested === true) return "reassessment";
  const decision = finding.decisions?.[0];
  if (decision?.action === "prioritize") return "priority";
  if (decision?.action === "accept" || decision?.action === "defer") {
    return reviewDue(decision.until, now);
  }
  return finding.category === "assessed-decision" ||
    finding.severity === "critical"
    ? "review"
    : "work";
}

export function isFocusFinding(finding: FindingSummary): boolean {
  const state = disposition(finding, Date.now());
  return (
    state !== "closed" &&
    state !== "later" &&
    (state === "priority" ||
      state === "review" ||
      finding.severity === "critical" ||
      finding.severity === "high" ||
      finding.severity === "medium")
  );
}

export function compareFindings(a: FindingSummary, b: FindingSummary): number {
  const openDiff =
    Number(isOpenFindingStatus(b.status)) -
    Number(isOpenFindingStatus(a.status));
  if (openDiff !== 0) return openDiff;
  const priority =
    Number(
      b.decisionStale !== true && b.decisions?.[0]?.action === "prioritize",
    ) -
    Number(
      a.decisionStale !== true && a.decisions?.[0]?.action === "prioritize",
    );
  if (priority !== 0) return priority;
  const sevDiff = SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity];
  if (sevDiff !== 0) return sevDiff;
  return Date.parse(b.createdAt) - Date.parse(a.createdAt);
}

export function sortFindings(
  findings: readonly FindingSummary[],
): FindingSummary[] {
  return [...findings].sort(compareFindings);
}

function mergeOutcomePages<T extends { readonly id: string }>(
  pages: readonly QueryOutcome<T[]>[],
): { readonly items: T[]; readonly unavailableError: unknown } {
  const seen = new Set<string>();
  const items: T[] = [];
  let unavailableError: unknown = null;
  for (const page of pages) {
    if (page.kind === "unavailable") {
      unavailableError = page.error;
      continue;
    }
    for (const item of page.value) {
      if (!seen.has(item.id)) {
        seen.add(item.id);
        items.push(item);
      }
    }
  }
  return { items, unavailableError };
}

export function loadedFromInfiniteOutcome<T extends { readonly id: string }>(
  query: UseInfiniteQueryResult<InfiniteData<QueryOutcome<T[]>>>,
): Loaded<T[]> {
  if (query.data === undefined) {
    if (query.error !== null) {
      return {
        status: "error",
        fetching: query.isFetching,
        errors: [{ path: [], error: query.error }],
      };
    }
    return { status: "loading", fetching: query.isFetching };
  }
  const { items, unavailableError } = mergeOutcomePages(query.data.pages);
  if (unavailableError !== null && items.length === 0) {
    return {
      status: "error",
      fetching: query.isFetching,
      errors: [{ path: [], error: unavailableError }],
    };
  }
  const refreshError = query.error ?? unavailableError;
  if (refreshError !== null) {
    return {
      status: "degraded",
      fetching: query.isFetching,
      errors: [{ path: [], error: refreshError }],
      data: items,
    };
  }
  return { status: "done", fetching: query.isFetching, data: items };
}
