import {
  renovateTargetToVersion,
  type RankedRenovateUpdate,
  type RenovateTarget,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import type { Severity } from "@shepherdjerred/ops-model/severity.ts";

import {
  STATUS,
  type RankedRow,
} from "#client/ops/pages/renovate-ranking-rows.ts";

const ADVISORY_ECOSYSTEM = "manual security review";
/** The scan's own words for a version upstream has not finished releasing. */
const PENDING_UPSTREAM = "The exact update is still pending upstream checks.";
/**
 * The sentence the scan opens with, listing ids of any advisory database.
 * `ranking.test.ts` in `packages/temporal` holds the scan to these words.
 */
const FIXED_ADVISORIES = /^Fixes known advisories (.+?)\.(?:\s|$)/u;

export type QueueTab = "all" | "action" | "ready" | "baking";
type Bucket = Exclude<QueueTab, "all"> | "settled";

export type UpdateState = {
  readonly label: string;
  readonly severity: Severity;
  /** Lower comes first: security, breaking, other action, ready, baking. */
  readonly rank: number;
  /** States drawn with their own icon instead of the severity's. */
  readonly kind?: "security" | "breaking" | "waiting";
};

/** A bulletin of a security feed, which names a post and not a version. */
export function isAdvisory(row: RankedRow): boolean {
  return row.candidate.ecosystem === ADVISORY_ECOSYSTEM;
}

function advisoryIds({ rationale }: RankedRenovateUpdate): string[] {
  const ids = FIXED_ADVISORIES.exec(rationale)?.[1];
  return ids === undefined ? [] : [...new Set(ids.split(", "))];
}

type AdvisoryFix = {
  readonly ids: readonly string[];
  readonly candidate: RankedRenovateUpdate;
  /** Set when the version the row offers lacks the fix and this one has it. */
  readonly version: string | undefined;
};

/** Published advisories the scan says this update, or another version, fixes. */
export function fixedAdvisories({
  candidate,
  group,
}: RankedRow): AdvisoryFix | undefined {
  const ids = advisoryIds(candidate);
  if (ids.length > 0) return { ids, candidate, version: undefined };
  // Versions are listed newest first, so this finds the first with a fix.
  const other = group.alternatives.findLast(
    (option) => advisoryIds(option.candidate).length > 0,
  );
  return other === undefined
    ? undefined
    : {
        ids: advisoryIds(other.candidate),
        candidate: other.candidate,
        version: renovateTargetToVersion(other.target),
      };
}

/**
 * How many packages the scan assessed together. Above one, its rationale, and
 * any advisory named there, is about the bundle and not about each package.
 */
export function bundleSize({
  candidate,
}: Pick<RankedRow, "candidate">): number {
  return new Set(candidate.targets.map(({ packageName }) => packageName)).size;
}

/** The target a row stands for: its verified pick, else the newest seen. */
export function rowTarget(row: RankedRow): RenovateTarget | undefined {
  return (row.group.selected ?? row.group.alternatives[0])?.target;
}

function isPendingUpstream(row: RankedRow): boolean {
  return row.candidate.blockers.includes(PENDING_UPSTREAM);
}

/** The tab for each status whose updates are all alike. */
const BUCKET: Readonly<
  Record<Exclude<RankedRow["status"], "blocked" | "unverified">, Bucket>
> = {
  manual: "action",
  review: "action",
  closed: "action",
  ready: "ready",
  queued: "ready",
  published: "ready",
  baking: "baking",
  // Renovate does nothing with a stale scan, so its updates wait too.
  stale: "baking",
  merged: "settled",
  landed: "settled",
  optional: "settled",
};

/**
 * Which tab an update counts in: Action holds what a person can do now,
 * Baking what can only wait, and `settled` is only under All.
 */
function bucketOf(row: RankedRow): Bucket {
  if (row.status === "blocked") {
    return row.waiting || isPendingUpstream(row) ? "baking" : "action";
  }
  if (row.status === "unverified") {
    // A named version can be looked up; a bare digest or commit cannot.
    const version = rowTarget(row)?.targetVersion ?? null;
    return version === null ? "baking" : "action";
  }
  return BUCKET[row.status];
}

const STATUS_SEVERITY: Readonly<Record<RankedRow["status"], Severity>> = {
  manual: "warning",
  blocked: "warning",
  review: "warning",
  closed: "warning",
  ready: "ok",
  published: "ok",
  merged: "ok",
  landed: "ok",
  queued: "info",
  baking: "info",
  stale: "unknown",
  unverified: "unknown",
  optional: "unknown",
};

const BUCKET_RANK: Readonly<Record<Bucket, number>> = {
  action: 2,
  ready: 3,
  baking: 4,
  settled: 5,
};

/**
 * What the State column says about one update. Breaking changes name the
 * state only where they are why a person must act; a ready or baking update
 * keeps its status and is marked breaking beside its version instead.
 */
export function updateState(row: RankedRow): UpdateState {
  const bucket = bucketOf(row);
  if (bucket === "action" && isAdvisory(row)) {
    return { label: "Security", severity: "error", rank: 0, kind: "security" };
  }
  if (row.hasBreaking && (row.status === "manual" || row.status === "review")) {
    return {
      label: "Breaking",
      severity: "warning",
      rank: 1,
      kind: "breaking",
    };
  }
  const rank = BUCKET_RANK[bucket];
  if (bucket === "baking" && row.status === "blocked") {
    const after = (row.candidate.manualBlockers ?? []).length > 0;
    return {
      label: isPendingUpstream(row)
        ? "Pending upstream"
        : `Baking, then ${after ? "manual" : "blocked"}`,
      severity: "info",
      rank,
      kind: "waiting",
    };
  }
  return {
    label: STATUS[row.status],
    severity: STATUS_SEVERITY[row.status],
    rank,
    ...(row.status === "baking" ? { kind: "waiting" } : {}),
  };
}

export function inTab(row: RankedRow, tab: QueueTab): boolean {
  return tab === "all" || bucketOf(row) === tab;
}
