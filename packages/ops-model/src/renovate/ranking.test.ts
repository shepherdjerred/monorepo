import { describe, expect, test } from "vitest";
import {
  groupRenovateUpdates,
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
