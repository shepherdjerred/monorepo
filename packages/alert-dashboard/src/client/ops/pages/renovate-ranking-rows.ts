import { Temporal } from "@js-temporal/polyfill";
import type { RenovateFacet } from "@shepherdjerred/ops-model/facets.ts";
import {
  compareRankedRenovateUpdates,
  groupRenovateUpdates,
  renovateEnrichmentMatchesTarget,
  renovateTargetFromVersion,
  renovateTargetToVersion,
  type RankedRenovateUpdate,
  type RenovateDisposition,
  type RenovateRankedQueue,
  type RenovateTarget,
  type RenovateUpdateGroup,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import {
  candidateEvidenceBucket,
  hasBreakingChanges,
  hasPrimaryAnnouncement,
  type EvidenceBucket,
} from "./renovate-evidence.ts";

export type Enrichment = NonNullable<RenovateFacet["enrichmentByCandidate"]>;

export const STATUS = {
  ready: "Ready",
  manual: "Manual",
  stale: "Waiting for scan",
  baking: "Baking",
  unverified: "Age unverified",
  review: "Needs review",
  optional: "Optional",
  queued: "Queued",
  blocked: "Blocked",
  published: "PR open",
  merged: "Merged",
  closed: "PR closed",
  landed: "On main",
};

export type RankedRow = {
  readonly group: RenovateUpdateGroup;
  readonly candidate: RankedRenovateUpdate;
  readonly entries: Enrichment[string] | undefined;
  readonly disposition: RenovateDisposition | undefined;
  readonly status: keyof typeof STATUS;
  /** Still inside its release-age wait, even if something else blocks it. */
  readonly waiting: boolean;
  readonly evidence: EvidenceBucket;
  readonly hasOfficialPost: boolean;
  readonly hasBreaking: boolean;
};

export function executionStatus(
  candidate: RankedRenovateUpdate,
  disposition: RenovateDisposition | undefined,
  stale: boolean,
  manual = false,
): RankedRow["status"] {
  if (disposition !== undefined) return disposition.status;
  if (manual) return "manual";
  if (candidate.blockers.length > 0) return "blocked";
  if (!candidate.needed) return "optional";
  if (candidate.bake.state === "waiting") return "baking";
  if (candidate.bake.state === "unknown") return "unverified";
  if (
    candidate.effort !== "xs" &&
    candidate.effort !== "s" &&
    candidate.effort !== "m"
  ) {
    return "review";
  }
  return stale ? "stale" : "ready";
}

export function versionRange(target: RenovateTarget): string {
  const from = renovateTargetFromVersion(target) ?? "Unpinned";
  const to = renovateTargetToVersion(target);
  if (from === to && target.digest !== null) {
    return `${to} · ${target.digest.replace(/^sha256:/u, "").slice(0, 12)}`;
  }
  return `${from} → ${to}`;
}

export function buildRankedRows(
  ranking: RenovateRankedQueue,
  enrichment: Enrichment | undefined,
  stale: boolean,
  now: number,
): readonly RankedRow[] {
  const { snapshot, dispositions } = ranking;
  return groupRenovateUpdates(snapshot, now)
    .flatMap((group): RankedRow[] => {
      const primary = group.selected ?? group.alternatives[0];
      if (primary === undefined) return [];
      const { candidate } = primary;
      const disposition = dispositions[candidate.id];
      const entries =
        group.selected === undefined
          ? undefined
          : enrichment?.[candidate.id]?.filter((entry) =>
              renovateEnrichmentMatchesTarget(entry, primary.target),
            );
      return [
        {
          group,
          entries,
          candidate: {
            ...candidate,
            effort: disposition?.revisedEffort ?? candidate.effort,
          },
          disposition,
          status: executionStatus(
            candidate,
            disposition,
            stale,
            group.selected?.manual,
          ),
          waiting:
            candidate.bake.state === "waiting" &&
            (candidate.bake.eligibleAt === null ||
              Temporal.Instant.from(candidate.bake.eligibleAt)
                .epochMilliseconds > now),
          evidence: candidateEvidenceBucket(entries),
          hasOfficialPost: hasPrimaryAnnouncement(entries),
          hasBreaking: hasBreakingChanges(entries),
        },
      ];
    })
    .sort((left, right) =>
      compareRankedRenovateUpdates(left.candidate, right.candidate),
    );
}
