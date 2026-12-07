import { describe, expect, it } from "vitest";
import { normalizeFilePath, type ProjectSummary } from "#shared/contract.ts";
import {
  buildAttackSurfaceMap,
  computeTileTone,
  highestSeverity,
} from "#domain/coverage.ts";
import { derivePointKey, slugify } from "#domain/keys.ts";
import { matchStalePoints } from "#domain/staleness.ts";

const SAMPLE_PROJECT: ProjectSummary = {
  id: "00000000-0000-4000-8000-000000000001",
  slug: "monorepo",
  name: "Monorepo",
  repoUrl: "https://github.com/shepherdjerred/monorepo",
  defaultBranch: "main",
  description: "",
  submoduleCount: 2,
  pointCount: 4,
  verifiedPointCount: 2,
  stalePointCount: 1,
  unverifiedPointCount: 1,
  openFindingCount: 3,
  highCriticalFindingCount: 1,
  scanCount: 1,
  learningCount: 0,
  lastScanAt: null,
  createdAt: "2026-12-07T00:00:00.000Z",
  updatedAt: "2026-12-07T00:00:00.000Z",
};

describe("domain keys", () => {
  it("normalizes file paths consistently", () => {
    expect(normalizeFilePath("./src/server/routes.ts")).toBe(
      "src/server/routes.ts",
    );
    expect(normalizeFilePath("/packages//security/src/a.ts")).toBe(
      "packages/security/src/a.ts",
    );
    expect(normalizeFilePath(String.raw`  .\foo\bar.ts  `)).toBe("foo/bar.ts");
  });

  it("derives deterministic point keys with and without symbols", () => {
    expect(
      derivePointKey("entry_point", "./src/routes.ts", "handleWebhook"),
    ).toBe("entry_point:src/routes.ts#handleWebhook");
    expect(derivePointKey("sink", "/src/db.ts", null)).toBe("sink:src/db.ts");
    expect(derivePointKey("sink", "src/db.ts", "   ")).toBe("sink:src/db.ts");
  });

  it("slugifies names cleanly", () => {
    expect(slugify("Scout API (Backend)")).toBe("scout-api-backend");
    expect(slugify("   ---   ")).toBe("item");
  });
});

describe("tile tones and severity ranking", () => {
  it("picks the highest severity across findings", () => {
    expect(highestSeverity([])).toBeNull();
    expect(highestSeverity(["info", "low"])).toBe("low");
    expect(highestSeverity(["medium", "critical", "high"])).toBe("critical");
  });

  it("prioritizes open high/critical and medium findings over point status", () => {
    expect(computeTileTone("verified", ["high"])).toBe("high_critical");
    expect(computeTileTone("unverified", ["critical"])).toBe("high_critical");
    expect(computeTileTone("verified", ["medium", "low"])).toBe("medium");
    expect(computeTileTone("verified", ["low", "info"])).toBe("verified");
    expect(computeTileTone("stale", ["low"])).toBe("stale");
    expect(computeTileTone("unverified", [])).toBe("unverified");
  });
});

describe("staleness matching", () => {
  it("matches only verified points whose normalized file path changed", () => {
    const points = [
      {
        id: "p1",
        filePath: "packages/api/src/auth.ts",
        status: "verified" as const,
      },
      {
        id: "p2",
        filePath: "packages/api/src/auth.ts",
        status: "unverified" as const,
      },
      {
        id: "p3",
        filePath: "packages/api/src/auth.ts",
        status: "stale" as const,
      },
      {
        id: "p4",
        filePath: "packages/api/src/other.ts",
        status: "verified" as const,
      },
    ];
    const matched = matchStalePoints(points, ["./packages/api/src/auth.ts"]);
    expect(matched.map((item) => item.id)).toEqual(["p1"]);
  });
});

describe("attack surface map aggregation", () => {
  it("computes KPIs, coverage percentages, lane counts, and tile tones", () => {
    const map = buildAttackSurfaceMap(
      SAMPLE_PROJECT,
      [
        {
          id: "sub-b",
          slug: "beta",
          name: "Beta",
          description: "",
          exposure: "internal",
          pathGlobs: [],
          sortOrder: 2,
        },
        {
          id: "sub-a",
          slug: "alpha",
          name: "Alpha",
          description: "",
          exposure: "public",
          pathGlobs: ["packages/alpha/**"],
          sortOrder: 1,
        },
      ],
      [
        {
          id: "pt-1",
          submoduleId: "sub-a",
          key: "entry_point:a.ts",
          lane: "entry_point",
          title: "Entry A",
          filePath: "a.ts",
          symbol: "handler",
          status: "verified",
        },
        {
          id: "pt-2",
          submoduleId: "sub-a",
          key: "sink:b.ts",
          lane: "sink",
          title: "Sink B",
          filePath: "b.ts",
          symbol: null,
          status: "stale",
        },
        {
          id: "pt-3",
          submoduleId: "sub-a",
          key: "access_control:c.ts",
          lane: "access_control",
          title: "Auth C",
          filePath: "c.ts",
          symbol: "verify",
          status: "verified",
        },
        {
          id: "pt-4",
          submoduleId: "sub-b",
          key: "security_config:d.ts",
          lane: "security_config",
          title: "Config D",
          filePath: "d.ts",
          symbol: null,
          status: "unverified",
        },
      ],
      [
        {
          id: "f-1",
          submoduleId: "sub-a",
          severity: "critical",
          pointIds: ["pt-1"],
        },
        {
          id: "f-2",
          submoduleId: "sub-a",
          severity: "medium",
          pointIds: ["pt-3"],
        },
        {
          id: "f-3",
          submoduleId: "sub-b",
          severity: "low",
          pointIds: [],
        },
      ],
    );

    expect(map.kpis).toEqual({
      totalPoints: 4,
      verifiedPoints: 2,
      stalePoints: 1,
      unverifiedPoints: 1,
      verifiedPercent: 50,
      staleUnverifiedPercent: 50,
      openFindings: 3,
      highCriticalFindings: 1,
      mediumFindings: 1,
    });
    expect(map.submodules.map((sub) => sub.slug)).toEqual(["alpha", "beta"]);
    const alpha = map.submodules[0];
    expect(alpha?.coveragePercent).toBe(66.7);
    expect(alpha?.lanes.entry_point.tiles[0]?.tileTone).toBe("high_critical");
    expect(alpha?.lanes.access_control.tiles[0]?.tileTone).toBe("medium");
    expect(alpha?.lanes.sink.tiles[0]?.tileTone).toBe("stale");
    expect(alpha?.lanes.trust_boundary.tiles).toEqual([]);
  });
});
