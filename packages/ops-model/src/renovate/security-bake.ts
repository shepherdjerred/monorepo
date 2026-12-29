import {
  requiredReleaseAgeMs,
  type RankedRenovateUpdate,
  type SecurityAdvisory,
  type SecurityAdvisorySeverity,
} from "./ranking.ts";

const SEVERITY_RANK: Readonly<Record<SecurityAdvisorySeverity, number>> = {
  CRITICAL: 4,
  HIGH: 3,
  MEDIUM: 2,
  LOW: 1,
};

function higherSeverity(
  left: SecurityAdvisorySeverity | undefined,
  right: SecurityAdvisorySeverity | undefined,
): SecurityAdvisorySeverity | undefined {
  if (left === undefined) return right;
  if (right === undefined) return left;
  return SEVERITY_RANK[left] >= SEVERITY_RANK[right] ? left : right;
}

export type SecurityAdvisoryImpactLike = {
  readonly maxFixedSeverity?: SecurityAdvisorySeverity;
  readonly source?: SecurityAdvisory["source"];
};

function highestSeveritySource(
  impacts: readonly SecurityAdvisoryImpactLike[],
): {
  readonly maxFixedSeverity?: SecurityAdvisorySeverity;
  readonly source: SecurityAdvisory["source"];
} {
  let maxFixedSeverity: SecurityAdvisorySeverity | undefined;
  let source: SecurityAdvisory["source"] = "osv";
  for (const impact of impacts) {
    const nextSeverity = higherSeverity(
      maxFixedSeverity,
      impact.maxFixedSeverity,
    );
    if (
      nextSeverity !== maxFixedSeverity ||
      (maxFixedSeverity === undefined && impact.source === "trivy")
    ) {
      source = impact.source ?? "osv";
    }
    maxFixedSeverity = nextSeverity;
  }
  return {
    source,
    ...(maxFixedSeverity === undefined ? {} : { maxFixedSeverity }),
  };
}

function buildSecurityAdvisory(input: {
  readonly impacts: readonly SecurityAdvisoryImpactLike[];
  readonly fixed: ReadonlySet<string>;
  readonly added: ReadonlySet<string>;
  readonly releaseSecuritySignals?: ReadonlySet<string>;
}): SecurityAdvisory | undefined {
  if (input.fixed.size === 0 || input.added.size > 0) return undefined;
  const { maxFixedSeverity, source } = highestSeveritySource(input.impacts);
  if (maxFixedSeverity === "CRITICAL" || maxFixedSeverity === "HIGH") {
    return {
      ids: [...input.fixed].sort(),
      maxSeverity: maxFixedSeverity,
      source,
    };
  }
  if ((input.releaseSecuritySignals?.size ?? 0) > 0) {
    return {
      ids: [...input.fixed].sort(),
      maxSeverity: "HIGH",
      source: "release-notes",
    };
  }
  return undefined;
}

export function resolveSecurityFastTrack(input: {
  readonly impacts: readonly SecurityAdvisoryImpactLike[];
  readonly fixed: ReadonlySet<string>;
  readonly added: ReadonlySet<string>;
  readonly releaseSecuritySignals?: ReadonlySet<string>;
  readonly baseBake: RankedRenovateUpdate["bake"];
  readonly now: Date | undefined;
}): {
  readonly bake: RankedRenovateUpdate["bake"];
  readonly securityAdvisory?: SecurityAdvisory;
} {
  const securityAdvisory = buildSecurityAdvisory(input);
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
