import {
  requiredReleaseAgeMs,
  type RankedRenovateUpdate,
  type SecurityAdvisory,
  type SecurityAdvisorySeverity,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import type { AdvisoryImpact } from "#activities/renovate/ranking-advisories.ts";
import type { LookupTarget } from "#activities/renovate/ranking-report.ts";
import { higherAdvisorySeverity } from "./osv-severity.ts";

function highestSeveritySource(
  entries: readonly LookupTarget[],
  advisories: ReadonlyMap<LookupTarget, AdvisoryImpact>,
): {
  readonly maxFixedSeverity?: SecurityAdvisorySeverity;
  readonly source: SecurityAdvisory["source"];
} {
  let maxFixedSeverity: SecurityAdvisorySeverity | undefined;
  let source: SecurityAdvisory["source"] = "osv";
  for (const entry of entries) {
    const impact = advisories.get(entry);
    const nextSeverity = higherAdvisorySeverity(
      maxFixedSeverity,
      impact?.maxFixedSeverity,
    );
    if (
      nextSeverity !== maxFixedSeverity ||
      (maxFixedSeverity === undefined && impact?.source === "trivy")
    ) {
      source = impact?.source ?? "osv";
    }
    maxFixedSeverity = nextSeverity;
  }
  return {
    source,
    ...(maxFixedSeverity === undefined ? {} : { maxFixedSeverity }),
  };
}

export function resolveSecurityFastTrack(input: {
  readonly entries: readonly LookupTarget[];
  readonly advisories: ReadonlyMap<LookupTarget, AdvisoryImpact>;
  readonly fixed: ReadonlySet<string>;
  readonly added: ReadonlySet<string>;
  readonly baseBake: RankedRenovateUpdate["bake"];
  readonly now: Date | undefined;
}): {
  readonly bake: RankedRenovateUpdate["bake"];
  readonly securityAdvisory?: SecurityAdvisory;
} {
  const { maxFixedSeverity, source } = highestSeveritySource(
    input.entries,
    input.advisories,
  );
  const securityAdvisory: SecurityAdvisory | undefined =
    input.fixed.size > 0 &&
    input.added.size === 0 &&
    (maxFixedSeverity === "CRITICAL" || maxFixedSeverity === "HIGH")
      ? {
          ids: [...input.fixed].sort(),
          maxSeverity: maxFixedSeverity,
          source,
        }
      : undefined;
  if (
    securityAdvisory === undefined ||
    input.baseBake.state === "unknown" ||
    input.baseBake.latestReleaseAt === undefined
  ) {
    return {
      bake: input.baseBake,
      ...(securityAdvisory === undefined ? {} : { securityAdvisory }),
    };
  }
  const requiredAge = requiredReleaseAgeMs({ securityAdvisory });
  const eligibleAtMs = Date.parse(input.baseBake.latestReleaseAt) + requiredAge;
  const nowMs = (input.now ?? new Date()).getTime();
  if (!Number.isFinite(eligibleAtMs) || !Number.isFinite(nowMs)) {
    return { bake: input.baseBake, securityAdvisory };
  }
  const eligibleAt = new Date(eligibleAtMs).toISOString();
  return {
    securityAdvisory,
    bake:
      eligibleAtMs > nowMs
        ? {
            state: "waiting",
            eligibleAt,
            latestReleaseAt: input.baseBake.latestReleaseAt,
            reason:
              "Security fast-track update is still within its release-age wait.",
          }
        : {
            state: "ready",
            eligibleAt,
            latestReleaseAt: input.baseBake.latestReleaseAt,
            reason:
              "All members passed the security fast-track release-age rule.",
          },
  };
}
