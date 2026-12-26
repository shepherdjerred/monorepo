import {
  requiredReleaseAgeMs,
  type RankedRenovateUpdate,
  type SecurityAdvisory,
  type SecurityAdvisorySeverity,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import type { AdvisoryImpact } from "#activities/renovate/ranking-advisories.ts";
import type { LookupTarget } from "#activities/renovate/ranking-report.ts";
import { higherAdvisorySeverity } from "./osv-severity.ts";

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
  let maxFixedSeverity: SecurityAdvisorySeverity | undefined;
  for (const entry of input.entries) {
    maxFixedSeverity = higherAdvisorySeverity(
      maxFixedSeverity,
      input.advisories.get(entry)?.maxFixedSeverity,
    );
  }
  const securityAdvisory: SecurityAdvisory | undefined =
    input.fixed.size > 0 &&
    input.added.size === 0 &&
    (maxFixedSeverity === "CRITICAL" || maxFixedSeverity === "HIGH")
      ? {
          ids: [...input.fixed].sort(),
          maxSeverity: maxFixedSeverity,
          source: "osv",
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
