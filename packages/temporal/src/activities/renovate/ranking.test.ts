import { describe, expect, test } from "vitest";
import {
  compareRankedRenovateUpdates,
  isRenovateUpdateEligible,
  RenovateRankingSnapshotSchema,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";

import { parseOsvVulnSeverity } from "./advisories/osv-severity.ts";
import {
  extractReleaseSecuritySignals,
  readRenovateAdvisories,
  renovateAdvisoryWarnings,
} from "./ranking-advisories.ts";
import { extractReleaseEvidence, rankLookupTargets } from "./ranking-assess.ts";
import {
  parseRenovateLookupInventory,
  type LookupTarget,
} from "./ranking-report.ts";

const now = new Date("2026-11-26T12:00:00Z");
const policy = {
  minimumReleaseAge: "30 days",
  minimumReleaseAgeBehaviour: "timestamp-required",
  internalChecksFilter: "strict",
};

function dependency(name: string, fields: Record<string, unknown> = {}) {
  return {
    depName: name,
    datasource: "npm",
    currentValue: "^1.1.0",
    currentVersion: "1.1.0",
    lockedVersion: "1.1.0",
    ...fields,
  };
}

function update(name: string, fields: Record<string, unknown> = {}) {
  return {
    branchName: `renovate/${name}`,
    updateType: "major",
    newValue: "^2.0.0",
    newVersion: "2.0.0",
    releaseTimestamp: "2026-10-26T11:30:00Z",
    ...fields,
  };
}

function file(packageFile: string, deps: readonly unknown[]) {
  return { packageFile, deps };
}

function lookup(
  deps: readonly unknown[],
  options: {
    config?: unknown;
    additionalFiles?: readonly unknown[];
  } = {},
) {
  return parseRenovateLookupInventory(
    {
      repositories: {
        local: {
          packageFiles: {
            bun: [
              file("package.json", deps),
              ...(options.additionalFiles ?? []),
            ],
          },
        },
      },
    },
    options.config ?? policy,
    now,
  );
}

function rank(targets: readonly LookupTarget[]) {
  return rankLookupTargets(targets, {
    advisories: new Map(),
    releases: new Map(),
  });
}

describe("Renovate manual reminders", () => {
  test.each([
    [
      "xenforo",
      "custom.xenforo",
      "packages/ops-model/src/forum-bundle-policy.json",
    ],
    ["the-storm/Chunky", "custom.modrinth", "packages/mc-harness/src/pins.ts"],
  ])("keeps %s visible as a manual reminder", (name, datasource, filePath) => {
    const inventory = lookup([], {
      additionalFiles: [
        file(filePath, [
          dependency(name, { datasource, updates: [update(name)] }),
        ]),
      ],
    });
    const candidates = rank(inventory.targets);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      name,
      bake: { state: "ready" },
      blockers: [expect.stringContaining("reminder only")],
    });
  });
});

describe("Renovate lookup ranking", () => {
  test("uses the configured public release source only for the matching datasource", () => {
    const reportedSource = "https://github.com/acme/private-artifacts";
    const publicSource = "https://github.com/acme/public-releases";
    const inventory = lookup(
      ["docker", "npm"].map((datasource) =>
        dependency("acme/tool", {
          datasource,
          sourceUrl: reportedSource,
          updates: [update("tool")],
        }),
      ),
      {
        config: {
          ...policy,
          packageRules: [
            {
              matchPackageNames: ["acme/tool"],
              matchDatasources: ["docker"],
              sourceUrl: publicSource,
            },
            {
              matchPackageNames: ["acme/tool"],
              matchDatasources: ["docker"],
              matchFileNames: ["other/package.json"],
              sourceUrl: "https://github.com/acme/other-releases",
            },
          ],
        },
      },
    );

    expect(inventory.targets).toMatchObject([
      { target: { sourceUrl: publicSource }, evidenceUrls: [publicSource] },
      { target: { sourceUrl: reportedSource }, evidenceUrls: [reportedSource] },
    ]);
  });

  test("distinguishes missing exact versions from failed OSV requests", () => {
    expect(
      renovateAdvisoryWarnings([
        { state: "missing-version", fixed: [], added: [] },
        { state: "missing-version", fixed: [], added: [] },
        { state: "unavailable", fixed: [], added: [] },
        { state: "assessed", fixed: [], added: [] },
      ]),
    ).toEqual([
      "OSV advisory checks need exact installed and target versions for 2 targets.",
      "OSV advisory lookups failed for 1 target.",
    ]);
  });

  test("retains XenForo as a manual reminder with an explicit blocker", () => {
    const inventory = lookup([
      dependency("xenforo", {
        datasource: "custom.xenforo",
        updates: [update("xenforo")],
      }),
    ]);
    const candidates = rank(inventory.targets);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]?.targets[0]?.packageName).toBe("xenforo");
    expect(candidates[0]?.blockers.join(" ")).toContain("reminder only");
  });

  test("preserves exact targets, group membership and candidate ID independently of lookup ordering", () => {
    const inventory = lookup(
      [dependency("react", { updates: [update("react-monorepo")] })],
      {
        additionalFiles: [
          file("packages/home/package.json", [
            dependency("react-dom", { updates: [update("react-monorepo")] }),
          ]),
        ],
      },
    );
    const candidates = rank(inventory.targets);

    expect(inventory.warnings).toEqual([]);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      name: "react, react-dom",
      effort: "m",
      bake: { state: "ready", eligibleAt: "2026-11-25T12:00:00.000Z" },
      targets: [
        {
          packageName: "react",
          filePath: "package.json",
          currentValue: "^1.1.0",
          targetValue: "^2.0.0",
        },
        {
          packageName: "react-dom",
          filePath: "packages/home/package.json",
          targetVersion: "2.0.0",
        },
      ],
    });
    expect(rank([...inventory.targets].reverse())).toEqual(candidates);
  });

  test("applies the buffer and holds undated package and datasource targets", () => {
    const inventory = lookup([
      dependency("young", {
        updates: [
          update("young", {
            releaseTimestamp: "2026-10-27T11:31:00Z",
            pendingChecks: true,
          }),
        ],
      }),
      dependency("talos", {
        updates: [update("talos", { releaseTimestamp: undefined })],
      }),
      dependency("custom-ref", {
        datasource: "git-refs",
        updates: [update("custom-ref", { releaseTimestamp: undefined })],
      }),
      dependency("undated", {
        updates: [
          update("undated", {
            releaseTimestamp: undefined,
            pendingChecks: true,
          }),
        ],
      }),
    ]);

    expect(
      inventory.targets.map(({ target, bake }) => [
        target.packageName,
        bake.state,
        bake.eligibleAt,
      ]),
    ).toEqual([
      ["young", "waiting", "2026-11-26T12:01:00.000Z"],
      ["talos", "unknown", null],
      ["custom-ref", "unknown", null],
      ["undated", "unknown", null],
    ]);
  });

  test("orders otherwise tied candidates by exact eligibility times with null first", () => {
    const [base] = rank(
      lookup([dependency("library", { updates: [update("library")] })]).targets,
    );
    if (base === undefined) throw new Error("expected ranked fixture");
    const candidate = (id: string, eligibleAt: string | null) => ({
      ...base,
      id,
      bake: { ...base.bake, eligibleAt },
    });
    expect(
      [
        candidate("later", "2026-11-26T12:00:00.500Z"),
        candidate("earlier", "2026-11-26T12:00:00Z"),
        candidate("no-date", null),
      ]
        .sort(compareRankedRenovateUpdates)
        .map((item) => item.id),
    ).toEqual(["no-date", "earlier", "later"]);
  });

  test("keeps one output pin while combining ready and pending observations", () => {
    const ready = update("library");
    const pending = update("library", { pendingChecks: true });
    for (const updates of [
      [ready, pending],
      [pending, ready],
      [ready, ready],
    ]) {
      const [candidate] = rank(
        lookup([dependency("library", { updates })]).targets,
      );
      expect(candidate?.targets).toHaveLength(1);
      expect(candidate?.bake.state).toBe(
        updates.includes(pending) ? "unknown" : "ready",
      );
    }
  });

  test("shows pending alternatives without claiming Renovate emitted an exact patch", () => {
    const inventory = lookup([
      dependency("example", {
        updates: [update("example", { pendingVersions: ["2.1.0", "2.2.0"] })],
      }),
    ]);
    expect(
      inventory.targets.map(({ target, bake, blocker }) => [
        target.targetVersion,
        bake.state,
        blocker !== null,
      ]),
    ).toEqual([
      ["2.0.0", "ready", false],
      ["2.1.0", "unknown", true],
      ["2.2.0", "unknown", true],
    ]);
  });
});

test.each([
  [undefined, "unknown", null],
  ["2026-10-27T11:31:00Z", "waiting", "2026-11-26T12:01:00.000Z"],
  ["2026-10-27T11:30:00Z", "ready", "2026-11-26T12:00:00.000Z"],
] as const)(
  "a digest released at %s makes its group %s",
  (releaseTimestamp, state, eligibleAt) => {
    const [group] = rank(
      lookup([
        dependency("library", { updates: [update("group")] }),
        dependency("other", {
          datasource: "docker",
          updates: [
            update("group", {
              updateType: "digest",
              newDigest: "sha256:" + "b".repeat(64),
              releaseTimestamp,
            }),
          ],
        }),
      ]).targets,
    );
    expect(group?.bake).toMatchObject({ state, eligibleAt });
    if (releaseTimestamp !== undefined) {
      expect(group?.bake.latestReleaseAt).toBe(
        new Date(releaseTimestamp).toISOString(),
      );
    }
  },
);

test("keeps populated release evidence but marks a mixed range incomplete", () => {
  const [target] = lookup([
    dependency("library", { updates: [update("library")] }),
  ]).targets;
  if (target === undefined) throw new Error("expected lookup fixture");
  const release = {
    name: "Example",
    prerelease: false,
    publishedAt: null,
  };
  const url = "https://github.com/example/library/releases/tag/v2.0.0";
  expect(
    extractReleaseEvidence(
      target,
      [
        {
          ...release,
          tagName: "v2.0.0",
          body: "Breaking changes: changed the API.",
          url,
        },
        {
          ...release,
          tagName: "v1.5.0",
          body: "",
          url: "https://github.com/example/library/releases/tag/v1.5.0",
        },
      ],
      true,
    ),
  ).toEqual({
    complete: false,
    sourceStatus: "empty-notes",
    breaking: true,
    urls: [url],
  });
});

describe("Renovate group evidence", () => {
  test("holds related candidates without discarding unrelated valid lookup results", () => {
    const inventory = lookup(
      [
        dependency("react", { lookupFailed: true }),
        dependency("react-dom", { updates: [update("react-monorepo")] }),
        dependency("independent", { updates: [update("independent")] }),
      ],
      {
        config: {
          ...policy,
          packageRules: [
            { groupName: "React", matchPackageNames: ["react", "react-dom"] },
          ],
        },
      },
    );
    expect(inventory.incompleteLookups).toBe(1);
    expect(inventory.warnings).toHaveLength(1);
    expect(
      rank(inventory.targets).map(({ name, blockers }) => [
        name,
        blockers.length,
      ]),
    ).toEqual([
      ["independent", 0],
      ["react-dom", 1],
    ]);
  });

  test("the global Renovate selector holds a grouped proposal when a scoped member lookup fails", () => {
    const inventory = lookup(
      [
        dependency("@scope/member", { lookupFailed: true }),
        dependency("sibling", { updates: [update("all")] }),
      ],
      {
        config: {
          ...policy,
          packageRules: [{ groupName: "All", matchPackageNames: ["*"] }],
        },
      },
    );
    const [candidate] = rank(inventory.targets);
    expect(candidate?.blockers).toContain(
      "A related declaration has incomplete Renovate lookup evidence.",
    );
  });

  test("a failed Docker lookup does not hold the unrelated npm package of the same name", () => {
    const inventory = lookup([
      dependency("redis", { datasource: "docker", lookupFailed: true }),
      dependency("redis", { updates: [update("redis-npm")] }),
    ]);
    expect(inventory.incompleteLookups).toBe(1);
    expect(rank(inventory.targets)[0]?.blockers).toEqual([]);
  });

  test("uses upstream breaking notes only within the exact upgrade range", () => {
    const inventory = lookup([
      dependency("library", { updates: [update("library")] }),
    ]);
    const [target] = inventory.targets;
    if (target === undefined) throw new Error("expected lookup fixture");
    const release = {
      name: "Example",
      body: "Breaking changes: changed the API.",
      url: "https://github.com/example/library/releases",
      prerelease: false,
      publishedAt: null,
    };
    const assess = (tagName: string) =>
      extractReleaseEvidence(target, [{ ...release, tagName }], true);
    expect(assess("v1.1.0").breaking).toBe(false);
    expect(assess("v2.0.0").breaking).toBe(true);
    expect(assess("v2.1.0").breaking).toBe(false);
  });

  test.each([
    [1, "m"],
    [8, "l"],
    [21, "xl"],
  ])(
    "incomplete upstream release coverage for %s paths is sized %s",
    (paths, effort) => {
      const member = dependency("library", {
        updates: [update("library", { updateType: "patch" })],
      });
      const inventory = lookup([member], {
        additionalFiles: Array.from({ length: paths - 1 }, (_, index) =>
          file(`packages/lib-${String(index)}/package.json`, [member]),
        ),
      });
      const [target] = inventory.targets;
      if (target === undefined) throw new Error("expected lookup fixture");
      const [candidate] = rankLookupTargets(inventory.targets, {
        advisories: new Map(),
        releases: new Map([
          [target, extractReleaseEvidence(target, [], false)],
        ]),
      });
      expect(candidate?.effort).toBe(effort);
      expect(candidate?.rationale).toContain(
        "Upstream release-note coverage is incomplete.",
      );
      expect(candidate?.rationale).not.toContain("Routine maintenance");
    },
  );

  test("surfaces invalid reports as errors instead of empty successful scans", () => {
    expect(() =>
      parseRenovateLookupInventory({ repositories: {} }, policy, now),
    ).toThrow("did not return an inventory");
    expect(() => lookup([])).toThrow("empty dependency inventory");
  });

  test("exposes lookup evidence, exclusions, and deprecations from the CLI and repo config", () => {
    const inventory = lookup(
      [
        dependency("library", {
          packageName: "@scope/library",
          sourceUrl: "https://github.com/example/library?tracking=private",
          changelogUrl: "https://github.com/example/library/releases",
          deprecationMessage: "The upstream package moved.",
          updates: [
            update("library"),
            update("library-replacement", {
              updateType: "replacement",
              newName: "@new/library",
            }),
          ],
        }),
        dependency("held", {
          skipReason: "disabled",
          updates: [update("held")],
        }),
        dependency("unavailable", { lookupFailed: true }),
        dependency("private-repo", { skipReason: "github-token-required" }),
      ],
      {
        config: {
          ...policy,
          packageRules: [
            {
              matchPackageNames: ["held"],
              enabled: false,
              description: "Needs an operator migration.",
            },
          ],
        },
      },
    );
    expect(inventory.targets.map(({ target }) => target.packageName)).toEqual([
      "library",
      "library",
    ]);
    expect(inventory.targets[0]?.target).toMatchObject({
      lookupName: "@scope/library",
      installedVersion: "1.1.0",
      updateType: "major",
      sourceUrl: "https://github.com/example/library",
      changelogUrl: "https://github.com/example/library/releases",
    });
    expect(inventory.deprecations).toEqual([
      {
        current: "library",
        replacement: "@new/library",
        notes: "The upstream package moved.",
      },
    ]);
    expect(inventory.exclusions).toMatchObject([
      {
        packageName: "held",
        reason: "Updates disabled · Needs an operator migration.",
      },
    ]);
    expect(inventory.lookupWarnings).toEqual([
      "Incomplete lookup for private-repo in package.json (github-token-required).",
      "Incomplete lookup for unavailable in package.json.",
    ]);
    const snapshot = RenovateRankingSnapshotSchema.parse({
      scannedAt: now.toISOString(),
      baseSha: "a".repeat(40),
      coverage: "partial",
      warnings: inventory.warnings,
      candidates: rank(inventory.targets),
      renovateVersion: "44.263.6",
      lookupWarnings: inventory.lookupWarnings,
      exclusions: inventory.exclusions,
      deprecations: inventory.deprecations,
    });
    expect(
      snapshot.candidates.flatMap(({ targets }) => targets),
    ).toContainEqual(
      expect.objectContaining({
        sourceUrl: "https://github.com/example/library",
        changelogUrl: "https://github.com/example/library/releases",
      }),
    );
  });
});

describe("Renovate advisory ranking", () => {
  test("raises urgency for a fixed advisory and holds a target that introduces one", async () => {
    const inventory = lookup([
      dependency("library", {
        currentValue: "1.1.0",
        lockedVersion: undefined,
        updates: [update("library")],
      }),
    ]);
    const fetchImpl: typeof fetch = Object.assign(
      async (url: string | Request | URL, init?: RequestInit) => {
        if (url === "https://api.osv.dev/v1/vulns/GHSA-fixed") {
          return Response.json({
            database_specific: { severity: "HIGH" },
          });
        }
        expect(url).toBe("https://api.osv.dev/v1/querybatch");
        expect(init?.body).toBe(
          JSON.stringify({
            queries: [
              {
                package: { ecosystem: "npm", name: "library" },
                version: "1.1.0",
              },
              {
                package: { ecosystem: "npm", name: "library" },
                version: "2.0.0",
              },
            ],
          }),
        );
        return Response.json({
          results: [
            { vulns: [{ id: "GHSA-fixed" }] },
            { vulns: [{ id: "GHSA-added" }] },
          ],
        });
      },
      { preconnect: fetch.preconnect },
    );
    const advisories = await readRenovateAdvisories(
      inventory.targets,
      fetchImpl,
    );
    const [candidate] = rankLookupTargets(inventory.targets, {
      advisories,
      releases: new Map(),
      now,
    });
    // Hub finds vulnerability fixes by this sentence: change it together with
    // `FIXED_ADVISORIES` in alert-dashboard's `renovate-group-state.ts`.
    expect(candidate).toMatchObject({
      rationale: expect.stringMatching(/^Fixes known advisories GHSA-fixed\./u),
      urgency: "high",
      effort: "unknown",
      evidenceUrls: [
        "https://osv.dev/vulnerability/GHSA-fixed",
        "https://osv.dev/vulnerability/GHSA-added",
      ],
      blockers: [
        "The target introduces an advisory absent from the installed version (GHSA-added).",
      ],
    });
    // Introducing a new advisory prevents security fast-track attachment.
    expect(candidate?.securityAdvisory).toBeUndefined();
  });
});

describe("Renovate security fast-track ranking", () => {
  test("resolves OSV severities with per-run caching, CVSS v3 fallback, and fast-tracks CRITICAL/HIGH bake", async () => {
    expect(
      parseOsvVulnSeverity({ database_specific: { severity: "MODERATE" } }),
    ).toBe("MEDIUM");
    expect(
      parseOsvVulnSeverity({
        severity: [
          {
            type: "CVSS_V3",
            score: "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H",
          },
        ],
      }),
    ).toBe("CRITICAL");
    expect(
      parseOsvVulnSeverity({
        severity: [
          {
            type: "CVSS_V3",
            score: "CVSS:3.1/AV:N/AC:L/PR:N/UI:R/S:U/C:H/I:H/A:N",
          },
        ],
      }),
    ).toBe("HIGH");

    // 2 hours old at `now` (2026-11-26T12:00:00Z): waiting under 30d rule,
    // ready immediately for CRITICAL, still waiting under 24h for HIGH.
    const twoHoursAgo = "2026-11-26T10:00:00Z";
    const twoDaysAgo = "2026-11-24T12:00:00Z";
    const inventory = lookup([
      dependency("crit-lib", {
        updates: [update("crit-lib", { releaseTimestamp: twoHoursAgo })],
      }),
      dependency("high-young", {
        updates: [update("high-young", { releaseTimestamp: twoHoursAgo })],
      }),
      dependency("high-aged", {
        updates: [update("high-aged", { releaseTimestamp: twoDaysAgo })],
      }),
      dependency("med-lib", {
        updates: [update("med-lib", { releaseTimestamp: twoDaysAgo })],
      }),
      dependency("undated-crit", {
        updates: [update("undated-crit", { releaseTimestamp: undefined })],
      }),
    ]);

    const vulnFetches: string[] = [];
    const fetchImpl: typeof fetch = Object.assign(
      async (url: string | Request | URL) => {
        const href =
          typeof url === "string"
            ? url
            : url instanceof URL
              ? url.href
              : url.url;
        if (href === "https://api.osv.dev/v1/querybatch") {
          return Response.json({
            results: [
              // crit-lib: 1.1.0 -> 2.0.0
              { vulns: [{ id: "GHSA-crit" }] },
              {},
              // high-young: 1.1.0 -> 2.0.0
              { vulns: [{ id: "GHSA-high" }] },
              {},
              // high-aged: 1.1.0 -> 2.0.0 (reuses GHSA-high to verify caching)
              { vulns: [{ id: "GHSA-high" }] },
              {},
              // med-lib: 1.1.0 -> 2.0.0
              { vulns: [{ id: "GHSA-med" }] },
              {},
              // undated-crit: 1.1.0 -> 2.0.0 (reuses GHSA-crit)
              { vulns: [{ id: "GHSA-crit" }] },
              {},
            ],
          });
        }
        vulnFetches.push(href);
        if (href.endsWith("/GHSA-crit")) {
          return Response.json({
            severity: [
              {
                type: "CVSS_V3",
                score: "CVSS:3.1/AV:N/AC:L/PR:N/UI:N/S:U/C:H/I:H/A:H",
              },
            ],
          });
        }
        if (href.endsWith("/GHSA-high")) {
          return Response.json({ database_specific: { severity: "HIGH" } });
        }
        if (href.endsWith("/GHSA-med")) {
          return Response.json({ database_specific: { severity: "MODERATE" } });
        }
        return new Response(null, { status: 404 });
      },
      { preconnect: fetch.preconnect },
    );

    const advisories = await readRenovateAdvisories(
      inventory.targets,
      fetchImpl,
    );
    // Each unique fixed ID fetched exactly once.
    expect(vulnFetches.sort()).toEqual([
      "https://api.osv.dev/v1/vulns/GHSA-crit",
      "https://api.osv.dev/v1/vulns/GHSA-high",
      "https://api.osv.dev/v1/vulns/GHSA-med",
    ]);

    const candidates = rankLookupTargets(inventory.targets, {
      advisories,
      releases: new Map(),
      now,
    });
    const byName = new Map(candidates.map((item) => [item.name, item]));

    const crit = byName.get("crit-lib");
    expect(crit?.securityAdvisory).toEqual({
      ids: ["GHSA-crit"],
      maxSeverity: "CRITICAL",
      source: "osv",
    });
    expect(crit?.bake).toMatchObject({
      state: "ready",
      latestReleaseAt: "2026-11-26T10:00:00.000Z",
      eligibleAt: "2026-11-26T10:00:00.000Z",
    });
    expect(
      crit !== undefined && isRenovateUpdateEligible(crit, now.getTime()),
    ).toBe(true);

    const highYoung = byName.get("high-young");
    expect(highYoung?.securityAdvisory?.maxSeverity).toBe("HIGH");
    expect(highYoung?.bake).toMatchObject({
      state: "waiting",
      latestReleaseAt: "2026-11-26T10:00:00.000Z",
      eligibleAt: "2026-11-27T10:00:00.000Z",
    });
    expect(
      highYoung !== undefined &&
        isRenovateUpdateEligible(highYoung, now.getTime()),
    ).toBe(false);

    const highAged = byName.get("high-aged");
    expect(highAged?.securityAdvisory?.maxSeverity).toBe("HIGH");
    expect(highAged?.bake).toMatchObject({
      state: "ready",
      latestReleaseAt: "2026-11-24T12:00:00.000Z",
      eligibleAt: "2026-11-25T12:00:00.000Z",
    });
    expect(
      highAged !== undefined &&
        isRenovateUpdateEligible(highAged, now.getTime()),
    ).toBe(true);

    const med = byName.get("med-lib");
    expect(med?.securityAdvisory).toBeUndefined();
    expect(med?.bake.state).toBe("waiting");

    const undated = byName.get("undated-crit");
    expect(undated?.securityAdvisory?.maxSeverity).toBe("CRITICAL");
    expect(undated?.bake.state).toBe("unknown");
    expect(undated?.bake.eligibleAt).toBeNull();
    expect(
      undated !== undefined && isRenovateUpdateEligible(undated, now.getTime()),
    ).toBe(false);
  });
});

describe("Renovate advisory edge cases", () => {
  test.each(["^1.1.0", "1.x", "npm:@scope/library@^1.1.0"])(
    "marks unresolved range %s as not assessed and skips the OSV query",
    async (currentValue) => {
      const inventory = lookup([
        dependency("library", {
          currentValue,
          lockedVersion: undefined,
          updates: [update("library")],
        }),
      ]);
      let requests = 0;
      const fetchImpl: typeof fetch = Object.assign(
        async () => {
          requests += 1;
          return Response.json({ results: [] });
        },
        { preconnect: fetch.preconnect },
      );
      const advisories = await readRenovateAdvisories(
        inventory.targets,
        fetchImpl,
      );
      expect(requests).toBe(0);
      expect([...advisories.values()][0]?.state).toBe("missing-version");
      const [candidate] = rankLookupTargets(inventory.targets, {
        advisories,
        releases: new Map(),
      });
      expect(candidate?.blockers).toContain(
        "Advisory assessment needs exact installed and target versions.",
      );
    },
  );

  test("keeps earlier advisory results and blocks targets from a failed batch", async () => {
    const inventory = lookup(
      Array.from({ length: 51 }, (_, index) =>
        dependency(`lib-${String(index)}`, {
          updates: [update(`lib-${String(index)}`)],
        }),
      ),
    );
    let requests = 0;
    const fetchImpl: typeof fetch = Object.assign(
      async () => {
        requests += 1;
        return requests === 1
          ? Response.json({
              results: Array.from({ length: 100 }, (_, index) =>
                index === 1 ? { vulns: [{ id: "GHSA-added" }] } : {},
              ),
            })
          : new Response(null, { status: 503 });
      },
      { preconnect: fetch.preconnect },
    );
    const advisories = await readRenovateAdvisories(
      inventory.targets,
      fetchImpl,
    );
    const candidates = rankLookupTargets(inventory.targets, {
      advisories,
      releases: new Map(),
    });
    const first = candidates.find(({ name }) => name === "lib-0");
    const independent = candidates.find(({ name }) => name === "lib-1");
    const failed = candidates.find(({ name }) => name === "lib-50");
    expect(requests).toBe(2);
    expect(first?.blockers).toContain(
      "The target introduces an advisory absent from the installed version (GHSA-added).",
    );
    expect(
      independent !== undefined &&
        isRenovateUpdateEligible(independent, now.getTime()),
    ).toBe(true);
    expect(failed?.blockers).toContain(
      "Advisory lookup did not complete for this target.",
    );
  });

  test("extracts component-prefixed monorepo tags and records explicit non-GitHub rationale", () => {
    const inventory = lookup([
      dependency("oxlint", {
        currentValue: "1.96.0",
        currentVersion: "1.96.0",
        sourceUrl: "https://github.com/oxc-project/oxc",
        updates: [
          update("oxlint", {
            updateType: "minor",
            newValue: "1.97.0",
            newVersion: "1.97.0",
          }),
        ],
      }),
    ]);
    const entry = inventory.targets[0];
    expect(entry).toBeDefined();
    if (entry === undefined) return;
    const extracted = extractReleaseEvidence(
      entry,
      [
        {
          tagName: "oxc_v0.72.0",
          name: "oxc_v0.72.0",
          body: "Breaking: unrelated rust crate",
          url: "https://github.com/oxc-project/oxc/releases/tag/oxc_v0.72.0",
          prerelease: false,
          publishedAt: "2026-11-20T00:00:00Z",
        },
        {
          tagName: "oxlint_v1.97.0",
          name: "oxlint_v1.97.0",
          body: "Adds new React lint rules.",
          url: "https://github.com/oxc-project/oxc/releases/tag/oxlint_v1.97.0",
          prerelease: false,
          publishedAt: "2026-11-21T00:00:00Z",
        },
      ],
      true,
    );
    expect(extracted).toEqual({
      complete: true,
      sourceStatus: "ok",
      breaking: false,
      urls: ["https://github.com/oxc-project/oxc/releases/tag/oxlint_v1.97.0"],
    });

    const [noSourceCandidate] = rankLookupTargets([entry], {
      advisories: new Map(),
      releases: new Map([
        [
          entry,
          {
            breaking: false,
            urls: [],
            complete: false,
            sourceStatus: "no-github-source",
          },
        ],
      ]),
    });
    expect(noSourceCandidate?.rationale).toContain(
      "No GitHub release source configured; check enrichment evidence.",
    );
  });

  test("extracts non-CVE security release-note signals while ignoring routine or explicit-CVE notes", () => {
    const base = {
      name: "Release",
      url: "https://github.com/home-assistant/core/releases/tag/2026.12.3",
      prerelease: false,
      publishedAt: "2026-12-26T00:00:00Z",
    };
    expect(
      extractReleaseSecuritySignals([
        {
          ...base,
          tagName: "2026.12.3",
          body: "Security fix: prevent authentication bypass in HTTP auth handler.",
        },
      ]),
    ).toEqual(["RELEASE-SECURITY:2026.12.3"]);
    expect(
      extractReleaseSecuritySignals([
        {
          ...base,
          tagName: "2026.12.2",
          body: "Bump dependencies and improve dashboard layout.",
        },
        {
          ...base,
          tagName: "2026.12.1",
          body: "Security fix for CVE-2026-99999 in websocket handler.",
        },
      ]),
    ).toEqual([]);
  });
});
