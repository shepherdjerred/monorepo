import { describe, expect, test } from "vitest";
import { extractReleaseEvidence, rankLookupTargets } from "./ranking-assess.ts";
import {
  parseRenovateLookupInventory,
  type LookupTarget,
} from "./ranking-report.ts";

const NOW = new Date("2026-12-26T00:00:00.000Z");

const POLICY = {
  minimumReleaseAge: "30 days",
  minimumReleaseAgeBehaviour: "timestamp-required",
  internalChecksFilter: "strict",
  packageRules: [],
};

function makeTarget(overrides: {
  depName?: string;
  datasource?: string;
  currentValue?: string;
  newVersion?: string;
  sourceUrl?: string;
  releaseTimestamp?: string;
}): LookupTarget {
  const depName = overrides.depName ?? "moby/buildkit";
  const datasource = overrides.datasource ?? "docker";
  const currentValue = overrides.currentValue ?? "0.35.1";
  const newVersion = overrides.newVersion ?? "0.35.2";
  const sourceUrl = overrides.sourceUrl ?? "https://github.com/moby/buildkit";
  const releaseTimestamp =
    overrides.releaseTimestamp ?? "2026-12-20T00:00:00.000Z";
  const inventory = parseRenovateLookupInventory(
    {
      repositories: {
        local: {
          packageFiles: {
            "custom.regex": [
              {
                packageFile: "packages/version-catalog/src/catalog.json",
                deps: [
                  {
                    depName,
                    packageName: depName,
                    datasource,
                    currentValue,
                    currentVersion: currentValue,
                    sourceUrl,
                    updates: [
                      {
                        branchName: `renovate/${depName}`,
                        newValue: newVersion,
                        newVersion,
                        updateType: "patch",
                        releaseTimestamp,
                      },
                    ],
                  },
                ],
              },
            ],
          },
        },
      },
    },
    POLICY,
    NOW,
  );
  const [target] = inventory.targets;
  if (target === undefined) throw new Error("expected lookup fixture");
  return target;
}

describe("release-note CVE and GHSA advisory detection", () => {
  test("extracts and normalizes CVE and GHSA ids from release titles and bodies in range only", () => {
    const target = makeTarget({
      depName: "opentofu/opentofu",
      datasource: "github-releases",
      currentValue: "1.13.11",
      newVersion: "1.13.13",
      sourceUrl: "https://github.com/opentofu/opentofu",
    });

    const evidence = extractReleaseEvidence(
      target,
      [
        {
          tagName: "v1.13.14",
          name: "v1.13.14 (CVE-2026-99999)",
          body: "Fixes GHSA-ffff-eeee-dddd above target.",
          url: "https://github.com/opentofu/opentofu/releases/tag/v1.13.14",
          prerelease: false,
          publishedAt: "2026-12-25T00:00:00.000Z",
        },
        {
          tagName: "v1.13.13",
          name: "v1.13.13 security fix for cve-2026-22222",
          body: "Addresses https://github.com/advisories/GHSA-ABCD-1234-WXYZ and CVE-2026-22222.",
          url: "https://github.com/opentofu/opentofu/releases/tag/v1.13.13",
          prerelease: false,
          publishedAt: "2026-12-22T00:00:00.000Z",
        },
        {
          tagName: "v1.13.12",
          name: "v1.13.12",
          body: "Fixes CVE-2026-11111 in provider handling.",
          url: "https://github.com/opentofu/opentofu/releases/tag/v1.13.12",
          prerelease: false,
          publishedAt: "2026-12-20T00:00:00.000Z",
        },
        {
          tagName: "v1.13.11",
          name: "v1.13.11",
          body: "Fixes CVE-2026-00001 already installed.",
          url: "https://github.com/opentofu/opentofu/releases/tag/v1.13.11",
          prerelease: false,
          publishedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
      true,
    );

    expect(evidence.advisories).toEqual([
      "CVE-2026-11111",
      "CVE-2026-22222",
      "GHSA-abcd-1234-wxyz",
    ]);
  });

  test("marks a baking Docker image update with release-note advisories as a high-urgency vulnerability fix", () => {
    const target = makeTarget({
      depName: "moby/buildkit",
      datasource: "docker",
      currentValue: "0.35.1",
      newVersion: "0.35.2",
      sourceUrl: "https://github.com/moby/buildkit",
      releaseTimestamp: "2026-12-20T00:00:00.000Z",
    });

    const releaseUrl = "https://github.com/moby/buildkit/releases/tag/v0.35.2";
    const releaseEvidence = extractReleaseEvidence(
      target,
      [
        {
          tagName: "v0.35.2",
          name: "v0.35.2",
          body: "Security release fixing CVE-2026-30001 and GHSA-1234-5678-9abc.",
          url: releaseUrl,
          prerelease: false,
          publishedAt: "2026-12-20T00:00:00.000Z",
        },
      ],
      true,
    );

    const [candidate] = rankLookupTargets([target], {
      advisories: new Map(),
      releases: new Map([[target, releaseEvidence]]),
    });

    // Matches Hub's FIXED_ADVISORIES parser in alert-dashboard.
    expect(candidate).toMatchObject({
      urgency: "high",
      bake: { state: "waiting" },
      rationale: expect.stringMatching(
        /^Fixes known advisories CVE-2026-30001, GHSA-1234-5678-9abc\./u,
      ),
    });
    expect(candidate?.evidenceUrls).toContain(
      "https://osv.dev/vulnerability/CVE-2026-30001",
    );
    expect(candidate?.evidenceUrls).toContain(
      "https://osv.dev/vulnerability/GHSA-1234-5678-9abc",
    );
    expect(candidate?.evidenceUrls).toContain(releaseUrl);
  });

  test("omits advisories property when release notes name no CVE or GHSA ids", () => {
    const target = makeTarget({});
    const evidence = extractReleaseEvidence(
      target,
      [
        {
          tagName: "v0.35.2",
          name: "v0.35.2",
          body: "Bug fixes and performance improvements.",
          url: "https://github.com/moby/buildkit/releases/tag/v0.35.2",
          prerelease: false,
          publishedAt: "2026-12-20T00:00:00.000Z",
        },
      ],
      true,
    );

    expect("advisories" in evidence).toBe(false);
  });

  test("does not report an advisory as fixed when OSV says the target introduces it", () => {
    const target = makeTarget({
      depName: "cli/cli",
      datasource: "github-releases",
      currentValue: "2.107.0",
      newVersion: "2.108.0",
      sourceUrl: "https://github.com/cli/cli",
    });

    const releaseEvidence = extractReleaseEvidence(
      target,
      [
        {
          tagName: "v2.108.0",
          name: "v2.108.0",
          body: "Fixes CVE-2026-40001. Known issue: GHSA-aaaa-bbbb-cccc.",
          url: "https://github.com/cli/cli/releases/tag/v2.108.0",
          prerelease: false,
          publishedAt: "2026-12-20T00:00:00.000Z",
        },
      ],
      true,
    );

    const [candidate] = rankLookupTargets([target], {
      advisories: new Map([
        [
          target,
          {
            state: "assessed",
            fixed: ["GHSA-1111-2222-3333"],
            added: ["GHSA-aaaa-bbbb-cccc"],
          },
        ],
      ]),
      releases: new Map([[target, releaseEvidence]]),
    });

    expect(candidate?.urgency).toBe("high");
    expect(candidate?.rationale).toMatch(
      /^Fixes known advisories GHSA-1111-2222-3333, CVE-2026-40001\./u,
    );
    expect(candidate?.rationale).not.toContain("GHSA-aaaa-bbbb-cccc");
  });

  test("keeps GitHub release URLs in evidenceUrls when release notes list many CVEs", () => {
    const target = makeTarget({});
    const releaseUrl = "https://github.com/moby/buildkit/releases/tag/v0.35.2";
    const manyCves = Array.from(
      { length: 15 },
      (_, index) => `CVE-2026-${String(10_000 + index)}`,
    ).join(", ");
    const releaseEvidence = extractReleaseEvidence(
      target,
      [
        {
          tagName: "v0.35.2",
          name: "v0.35.2",
          body: `Security updates: ${manyCves}`,
          url: releaseUrl,
          prerelease: false,
          publishedAt: "2026-12-20T00:00:00.000Z",
        },
      ],
      true,
    );

    const [candidate] = rankLookupTargets([target], {
      advisories: new Map(),
      releases: new Map([[target, releaseEvidence]]),
    });

    expect(candidate?.evidenceUrls).toContain(releaseUrl);
    expect(candidate?.evidenceUrls).toContain(
      "https://osv.dev/vulnerability/CVE-2026-10000",
    );
  });
});
