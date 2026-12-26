import { describe, expect, test } from "vitest";
import {
  groupRenovateUpdates,
  isRenovateUpdateEligible,
  RankedRenovateUpdateSchema,
  RENOVATE_MIN_RELEASE_AGE_MS,
  RENOVATE_SECURITY_CRITICAL_MIN_RELEASE_AGE_MS,
  RENOVATE_SECURITY_HIGH_MIN_RELEASE_AGE_MS,
  requiredReleaseAgeMs,
  type RankedRenovateUpdate,
  type RenovateRankingSnapshot,
  type RenovateTarget,
} from "./ranking.ts";

const NOW = Date.parse("2026-12-19T00:00:00Z");
const PIN: RenovateTarget = {
  manager: "bun",
  datasource: "npm",
  packageName: "example",
  filePath: "package.json",
  currentValue: "^1.0.0",
  currentVersion: "1.0.0",
  currentDigest: null,
  targetValue: "^1.1.0",
  targetVersion: "1.1.0",
  digest: null,
};

function candidate(id: string, target: RenovateTarget): RankedRenovateUpdate {
  return {
    id,
    name: id,
    ecosystem: "npm",
    targets: [target],
    urgency: "medium",
    effort: "s",
    needed: true,
    rationale: "Upgrade",
    evidenceUrls: [],
    bake: {
      state: "ready",
      eligibleAt: "2026-12-15T00:00:00Z",
      latestReleaseAt: "2026-11-15T00:00:00Z",
      reason: "Ready",
    },
    blockers: [],
  };
}

function snapshot(candidates: RankedRenovateUpdate[]): RenovateRankingSnapshot {
  return {
    baseSha: "a".repeat(40),
    scannedAt: new Date(NOW).toISOString(),
    coverage: "complete",
    warnings: [],
    candidates,
  };
}

describe("grouping ranked dependency updates", () => {
  test("selects the newest aged release and leaves newer waiting releases in the alternatives", () => {
    const newest = candidate("major", {
      ...PIN,
      targetVersion: "2.0.0",
      targetValue: "^2.0.0",
    });
    const groups = groupRenovateUpdates(
      snapshot([
        candidate("minor", PIN),
        candidate("later-minor", {
          ...PIN,
          targetVersion: "1.10.0",
          targetValue: "^1.10.0",
        }),
        {
          ...newest,
          bake: {
            ...newest.bake,
            state: "waiting",
            eligibleAt: "2027-01-01T00:00:00Z",
          },
        },
      ]),
      NOW,
    );

    expect(groups).toHaveLength(1);
    expect(groups[0]?.selected?.candidate.id).toBe("later-minor");
    expect(
      groups[0]?.alternatives.map((option) => option.candidate.id),
    ).toEqual(["major", "later-minor", "minor"]);
  });

  test("retains distinct sources, installed versions, image variants and exact digest updates", () => {
    const docker = {
      ...PIN,
      manager: "dockerfile",
      datasource: "docker",
      targetValue: "1.2.0-alpine",
      targetVersion: "1.2.0-alpine",
    };
    const groups = groupRenovateUpdates(
      snapshot([
        candidate("primary", PIN),
        candidate("alternate-source", {
          ...PIN,
          registryUrl: "https://mirror.example",
        }),
        candidate("alternate-baseline", { ...PIN, installedVersion: "1.0.3" }),
        candidate("alpine", docker),
        candidate("slim", {
          ...docker,
          targetVersion: "1.2.0-slim",
          targetValue: "1.2.0-slim",
        }),
        candidate("digest-a", {
          ...docker,
          targetVersion: "1.0.0",
          targetValue: "1.0.0",
          updateType: "digest",
          digest: "sha256:a",
        }),
        candidate("digest-b", {
          ...docker,
          targetVersion: "1.0.0",
          targetValue: "1.0.0",
          updateType: "digest",
          digest: "sha256:b",
        }),
      ]),
      NOW,
    );

    expect(groups).toHaveLength(7);
  });

  test("keeps legacy candidates without exact release evidence visible without selecting them", () => {
    const base = candidate("legacy", PIN);
    const [group] = groupRenovateUpdates(
      snapshot([
        {
          ...base,
          bake: {
            state: "ready",
            eligibleAt: base.bake.eligibleAt,
            reason: "Aged",
          },
        },
      ]),
      NOW,
    );

    expect(group?.alternatives).toHaveLength(1);
    expect(group?.selected).toBeUndefined();
  });
});

describe("security fast-track release-age eligibility", () => {
  test("computes requiredReleaseAgeMs by advisory severity", () => {
    const base = candidate("lib", PIN);
    expect(requiredReleaseAgeMs(base)).toBe(RENOVATE_MIN_RELEASE_AGE_MS);
    expect(
      requiredReleaseAgeMs({
        securityAdvisory: {
          ids: ["GHSA-1"],
          maxSeverity: "CRITICAL",
          source: "osv",
        },
      }),
    ).toBe(RENOVATE_SECURITY_CRITICAL_MIN_RELEASE_AGE_MS);
    expect(
      requiredReleaseAgeMs({
        securityAdvisory: {
          ids: ["GHSA-2"],
          maxSeverity: "HIGH",
          source: "trivy",
        },
      }),
    ).toBe(RENOVATE_SECURITY_HIGH_MIN_RELEASE_AGE_MS);
    expect(
      requiredReleaseAgeMs({
        securityAdvisory: {
          ids: ["GHSA-3"],
          maxSeverity: "MEDIUM",
          source: "osv",
        },
      }),
    ).toBe(RENOVATE_MIN_RELEASE_AGE_MS);
    expect(
      requiredReleaseAgeMs({
        securityAdvisory: {
          ids: ["GHSA-4"],
          maxSeverity: "LOW",
          source: "osv",
        },
      }),
    ).toBe(RENOVATE_MIN_RELEASE_AGE_MS);
  });

  test("admits CRITICAL immediately and HIGH after 24h while never waiving unknown timestamps", () => {
    const releaseAt = "2026-12-18T00:00:00Z";
    const critical: RankedRenovateUpdate = RankedRenovateUpdateSchema.parse({
      ...candidate("critical", PIN),
      urgency: "high",
      securityAdvisory: {
        ids: ["GHSA-crit-1"],
        maxSeverity: "CRITICAL",
        source: "osv",
      },
      bake: {
        state: "ready",
        latestReleaseAt: releaseAt,
        eligibleAt: releaseAt,
        reason: "Fast-track",
      },
    });
    expect(isRenovateUpdateEligible(critical, Date.parse(releaseAt))).toBe(
      true,
    );
    expect(
      groupRenovateUpdates(snapshot([critical]), Date.parse(releaseAt))[0]
        ?.selected?.candidate.id,
    ).toBe("critical");

    const highAt24h: RankedRenovateUpdate = {
      ...critical,
      id: "high",
      securityAdvisory: {
        ids: ["GHSA-high-1"],
        maxSeverity: "HIGH",
        source: "osv",
      },
      bake: {
        state: "ready",
        latestReleaseAt: releaseAt,
        eligibleAt: "2026-12-19T00:00:00Z",
        reason: "Fast-track 24h",
      },
    };
    expect(
      isRenovateUpdateEligible(highAt24h, Date.parse("2026-12-18T12:00:00Z")),
    ).toBe(false);
    expect(
      isRenovateUpdateEligible(highAt24h, Date.parse("2026-12-19T00:00:00Z")),
    ).toBe(true);
    // Reject a premature eligibleAt below 24h for HIGH
    expect(
      isRenovateUpdateEligible(
        {
          ...highAt24h,
          bake: {
            ...highAt24h.bake,
            eligibleAt: "2026-12-18T12:00:00Z",
          },
        },
        NOW,
      ),
    ).toBe(false);

    // Routine or MEDIUM still requires full 30 days
    expect(
      isRenovateUpdateEligible(
        {
          ...highAt24h,
          securityAdvisory: {
            ids: ["GHSA-med-1"],
            maxSeverity: "MEDIUM",
            source: "osv",
          },
        },
        NOW,
      ),
    ).toBe(false);

    // Never waive unknown state or missing latestReleaseAt even for CRITICAL
    expect(
      isRenovateUpdateEligible(
        {
          ...critical,
          bake: { state: "unknown", eligibleAt: null, reason: "Missing date" },
        },
        NOW,
      ),
    ).toBe(false);
    expect(
      isRenovateUpdateEligible(
        {
          ...critical,
          bake: {
            state: "ready",
            eligibleAt: releaseAt,
            reason: "Missing latestReleaseAt",
          },
        },
        NOW,
      ),
    ).toBe(false);
  });
});
