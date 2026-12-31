import { readFile } from "node:fs/promises";
import { describe, expect, test } from "vitest";
import { FullCatalogSchema } from "#activities/remediation/version-catalog-schema.ts";
import {
  matchGitHubRepoAdvisories,
  readGitHubRepoAdvisories,
} from "./advisories/github-advisories.ts";
import { extractReleaseEvidence, rankLookupTargets } from "./ranking-assess.ts";
import { githubReleaseSource } from "./ranking-diagnostics.ts";
import {
  dockerImageRef,
  scanDockerImageAdvisories,
  type TrivyCommandRunner,
} from "./advisories/docker-security.ts";
import {
  parseRenovateLookupInventory,
  type LookupTarget,
} from "./ranking-report.ts";

const NOW = new Date("2026-12-28T00:00:00.000Z");

const WRAPPER_POLICY = {
  minimumReleaseAge: "30 days",
  minimumReleaseAgeBehaviour: "timestamp-required",
  internalChecksFilter: "strict",
  packageRules: [
    {
      matchDatasources: ["docker"],
      matchPackageNames: ["linuxserver/syncthing"],
      sourceUrl: "https://github.com/syncthing/syncthing",
    },
    {
      matchDatasources: ["docker"],
      matchPackageNames: ["home-assistant/home-assistant"],
      sourceUrl: "https://github.com/home-assistant/core",
    },
  ],
};

function makeDockerTarget(overrides: {
  depName: string;
  packageName?: string;
  registryUrl?: string;
  filePath?: string;
  currentValue: string;
  currentDigest?: string;
  newVersion: string;
  newDigest?: string;
  sourceUrl?: string;
  releaseTimestamp?: string;
}): LookupTarget {
  const inventory = parseRenovateLookupInventory(
    {
      repositories: {
        local: {
          packageFiles: {
            "custom.regex": [
              {
                packageFile:
                  overrides.filePath ??
                  "packages/version-catalog/src/catalog.json",
                deps: [
                  {
                    depName: overrides.depName,
                    packageName: overrides.packageName ?? overrides.depName,
                    datasource: "docker",
                    registryUrls: [overrides.registryUrl ?? "https://ghcr.io"],
                    currentValue: overrides.currentValue,
                    currentVersion: overrides.currentValue,
                    ...(overrides.currentDigest === undefined
                      ? {}
                      : { currentDigest: overrides.currentDigest }),
                    ...(overrides.sourceUrl === undefined
                      ? {}
                      : { sourceUrl: overrides.sourceUrl }),
                    updates: [
                      {
                        branchName: `renovate/${overrides.depName}`,
                        newValue: overrides.newVersion,
                        newVersion: overrides.newVersion,
                        ...(overrides.newDigest === undefined
                          ? {}
                          : { newDigest: overrides.newDigest }),
                        updateType: "minor",
                        releaseTimestamp:
                          overrides.releaseTimestamp ??
                          "2026-12-26T00:00:00.000Z",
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
    WRAPPER_POLICY,
    NOW,
  );
  const [target] = inventory.targets;
  if (target === undefined) throw new Error("expected docker lookup fixture");
  return target;
}

describe("wrapper Docker image upstream sourceUrl and GitHub advisory scanning", () => {
  test("maps linuxserver/syncthing to syncthing/syncthing and detects upstream release-note CVEs", () => {
    const target = makeDockerTarget({
      depName: "linuxserver/syncthing",
      currentValue: "2.1.7",
      newVersion: "2.2.0",
      // Renovate CLI lookup reports the wrapper repo before packageRules apply.
      sourceUrl: "https://github.com/linuxserver/docker-syncthing",
    });

    expect(target.target.sourceUrl).toBe(
      "https://github.com/syncthing/syncthing",
    );
    expect(githubReleaseSource(target)).toEqual({
      owner: "syncthing",
      name: "syncthing",
    });

    const releaseUrl =
      "https://github.com/syncthing/syncthing/releases/tag/v2.2.0";
    const releaseEvidence = extractReleaseEvidence(
      target,
      [
        {
          tagName: "v2.2.0",
          name: "v2.2.0",
          body: "Security release fixing CVE-2026-147690 in relay handling.",
          url: releaseUrl,
          prerelease: false,
          publishedAt: "2026-12-26T00:00:00.000Z",
        },
      ],
      true,
    );

    expect(releaseEvidence.advisories).toEqual(["CVE-2026-147690"]);

    const [candidate] = rankLookupTargets([target], {
      advisories: new Map(),
      releases: new Map([[target, releaseEvidence]]),
      now: NOW,
    });
    expect(candidate?.urgency).toBe("high");
    expect(candidate?.rationale).toMatch(
      /^Fixes known advisories CVE-2026-147690\./u,
    );
    expect(candidate?.evidenceUrls).toContain(releaseUrl);
  });

  test("resolves registry-prefixed wrapper image names and reads upstream GitHub repository advisories", async () => {
    const target = makeDockerTarget({
      depName: "ghcr.io/linuxserver/syncthing",
      currentValue: "2.1.7",
      newVersion: "2.2.0",
      releaseTimestamp: "2026-12-26T00:00:00.000Z",
    });

    expect(githubReleaseSource(target)).toEqual({
      owner: "syncthing",
      name: "syncthing",
    });

    const advisoryUrl =
      "https://github.com/syncthing/syncthing/security/advisories/GHSA-1111-2222-3333";
    const fetchImpl = (url: string) => {
      expect(url).toContain(
        "/repos/syncthing/syncthing/security-advisories?per_page=30",
      );
      return Promise.resolve(
        Response.json([
          {
            ghsa_id: "GHSA-1111-2222-3333",
            cve_id: "CVE-2026-147690",
            html_url: advisoryUrl,
            severity: "high",
            state: "published",
            vulnerabilities: [
              {
                vulnerable_version_range: "< 2.2.0",
                patched_versions: "2.2.0",
              },
            ],
          },
        ]),
      );
    };

    const { impacts, warnings } = await readGitHubRepoAdvisories([target], {
      fetchImpl,
    });
    expect(warnings).toEqual([]);
    expect(impacts.get(target)).toEqual({
      state: "assessed",
      fixed: ["CVE-2026-147690"],
      added: [],
      source: "osv",
      maxFixedSeverity: "HIGH",
      evidenceUrls: [advisoryUrl],
    });

    const [candidate] = rankLookupTargets([target], {
      advisories: impacts,
      releases: new Map(),
      now: NOW,
    });
    expect(candidate?.urgency).toBe("high");
    expect(candidate?.securityAdvisory).toEqual({
      ids: ["CVE-2026-147690"],
      maxSeverity: "HIGH",
      source: "osv",
    });
    // HIGH severity fast-tracks to 24h; release is 48h old so bake is ready.
    expect(candidate?.bake.state).toBe("ready");
    expect(candidate?.evidenceUrls).toContain(advisoryUrl);
  });

  test("maps home-assistant/home-assistant to home-assistant/core", () => {
    const target = makeDockerTarget({
      depName: "home-assistant/home-assistant",
      currentValue: "2026.11.3",
      newVersion: "2026.12.3",
    });
    expect(target.target.sourceUrl).toBe(
      "https://github.com/home-assistant/core",
    );
    expect(githubReleaseSource(target)).toEqual({
      owner: "home-assistant",
      name: "core",
    });
  });

  test("rejects multi-branch GitHub advisory when target remains inside another affected range", () => {
    const multiBranchAdvisory = [
      {
        ghsa_id: "GHSA-aaaa-bbbb-cccc",
        cve_id: "CVE-2026-90001",
        html_url:
          "https://github.com/syncthing/syncthing/security/advisories/GHSA-aaaa-bbbb-cccc",
        severity: "critical",
        state: "published",
        vulnerabilities: [
          {
            vulnerable_version_range: "< 1.2.10",
            patched_versions: "1.2.10",
          },
          {
            vulnerable_version_range: ">= 1.3.0, < 1.3.5",
            patched_versions: "1.3.5",
          },
        ],
      },
    ];

    const stillVulnerableTarget = makeDockerTarget({
      depName: "linuxserver/syncthing",
      currentValue: "1.2.9",
      newVersion: "1.3.1",
      releaseTimestamp: "2026-12-27T20:00:00.000Z",
    });
    expect(
      matchGitHubRepoAdvisories(stillVulnerableTarget, multiBranchAdvisory),
    ).toBeUndefined();

    const fixedTarget = makeDockerTarget({
      depName: "linuxserver/syncthing",
      currentValue: "1.2.9",
      newVersion: "1.3.5",
      releaseTimestamp: "2026-12-27T20:00:00.000Z",
    });
    expect(matchGitHubRepoAdvisories(fixedTarget, multiBranchAdvisory)).toEqual(
      {
        state: "assessed",
        fixed: ["CVE-2026-90001"],
        added: [],
        source: "osv",
        maxFixedSeverity: "CRITICAL",
        evidenceUrls: [
          "https://github.com/syncthing/syncthing/security/advisories/GHSA-aaaa-bbbb-cccc",
        ],
      },
    );

    const unparseableRange = [
      {
        ghsa_id: "GHSA-dddd-eeee-ffff",
        cve_id: "CVE-2026-90002",
        severity: "high",
        state: "published",
        vulnerabilities: [
          {
            vulnerable_version_range: "all versions",
            patched_versions: "1.3.5",
          },
        ],
      },
    ];
    expect(
      matchGitHubRepoAdvisories(fixedTarget, unparseableRange),
    ).toBeUndefined();
  });
});

const missingTrivyRunner: TrivyCommandRunner = () =>
  Promise.reject(
    Object.assign(new Error("spawn trivy ENOENT"), { code: "ENOENT" }),
  );

const failingTrivyRunner: TrivyCommandRunner = () =>
  Promise.resolve({ exitCode: 1, stdout: "" });

const OLD_DIGEST = `sha256:${"a".repeat(64)}`;
const NEW_DIGEST = `sha256:${"b".repeat(64)}`;

function trivyReportJson(
  vulns: readonly {
    VulnerabilityID: string;
    PkgName: string;
    InstalledVersion: string;
    FixedVersion?: string;
    Severity: "CRITICAL" | "HIGH" | "MEDIUM" | "LOW";
    PrimaryURL?: string;
  }[],
): string {
  return JSON.stringify({
    SchemaVersion: 2,
    ...(vulns.length === 0
      ? {}
      : { Results: [{ Target: "Python", Vulnerabilities: [...vulns] }] }),
  });
}

describe("Trivy catalog coverage", () => {
  test("checks a fix in the last of 45 pairs and scans each reference once", async () => {
    const targets = Array.from({ length: 45 }, (_, index) =>
      makeDockerTarget({
        depName: "library/nginx",
        currentValue: "1.0.0",
        newVersion: `1.1.${String(index)}`,
      }),
    );
    const last = targets.at(-1);
    if (last === undefined) throw new Error("Expected a last target");
    const vulnerable = trivyReportJson([
      {
        VulnerabilityID: "CVE-2026-55555",
        PkgName: "openssl",
        InstalledVersion: "3.0.0",
        Severity: "HIGH",
      },
    ]);
    const fixed = dockerImageRef(last.target, "target");
    let calls = 0;
    const result = await scanDockerImageAdvisories(targets, {
      runTrivy: async (args) => {
        calls += 1;
        return {
          exitCode: 0,
          stdout: args.at(-1) === fixed ? trivyReportJson([]) : vulnerable,
        };
      },
    });
    expect(calls).toBe(46);
    expect(result.warnings).toEqual([]);
    expect(result.impacts.get(last)?.fixed).toEqual(["CVE-2026-55555"]);
  });

  test("reports unscanned references after the ranking deadline", async () => {
    const target = makeDockerTarget({
      depName: "library/nginx",
      currentValue: "1.0.0",
      newVersion: "1.1.0",
    });
    let calls = 0;
    const result = await scanDockerImageAdvisories([target, target], {
      deadlineMs: Date.now() - 1,
      runTrivy: async () => {
        calls += 1;
        return { exitCode: 0, stdout: trivyReportJson([]) };
      },
    });
    expect(calls).toBe(0);
    expect(result.impacts.size).toBe(0);
    expect(result.warnings).toEqual([
      "Trivy reached its ranking deadline before scanning 2 of 2 unique image references.",
    ]);
  });
});

describe("Trivy Docker image transitive CVE diffing", () => {
  test("raises urgency, attaches trivy securityAdvisory and fast-tracks when target image fixes a transitive CVE", async () => {
    const target = makeDockerTarget({
      depName: "home-assistant/home-assistant",
      currentValue: "2026.11.3",
      currentDigest: OLD_DIGEST,
      newVersion: "2026.12.3",
      newDigest: NEW_DIGEST,
      releaseTimestamp: "2026-12-27T20:00:00.000Z",
    });

    const currentRef = `ghcr.io/home-assistant/home-assistant@${OLD_DIGEST}`;
    const targetRef = `ghcr.io/home-assistant/home-assistant@${NEW_DIGEST}`;
    expect(dockerImageRef(target.target, "current")).toBe(currentRef);
    expect(dockerImageRef(target.target, "target")).toBe(targetRef);

    const runTrivy: TrivyCommandRunner = async (args) => {
      const backend = args.indexOf("--cache-backend");
      expect(args.slice(backend, backend + 2)).toEqual([
        "--cache-backend",
        "memory",
      ]);
      const ref = args.at(-1);
      if (ref === currentRef) {
        return {
          exitCode: 0,
          stdout: trivyReportJson([
            {
              VulnerabilityID: "CVE-2026-55555",
              PkgName: "orjson",
              InstalledVersion: "3.10.12",
              FixedVersion: "3.11.0",
              Severity: "CRITICAL",
              PrimaryURL: "https://avd.aquasec.com/nvd/cve-2026-55555",
            },
            {
              VulnerabilityID: "CVE-2026-00001",
              PkgName: "openssl",
              InstalledVersion: "3.0.0",
              Severity: "HIGH",
            },
          ]),
        };
      }
      if (ref === targetRef) {
        return {
          exitCode: 0,
          stdout: trivyReportJson([
            {
              VulnerabilityID: "CVE-2026-00001",
              PkgName: "openssl",
              InstalledVersion: "3.0.0",
              Severity: "HIGH",
            },
          ]),
        };
      }
      throw new Error(`unexpected image ref: ${String(ref)}`);
    };

    const { impacts, warnings } = await scanDockerImageAdvisories([target], {
      runTrivy,
      trivyDbMetadataPath: "/nonexistent/trivy/metadata.json",
    });

    expect(warnings).toEqual([]);
    expect(impacts.get(target)).toEqual({
      state: "assessed",
      fixed: ["CVE-2026-55555"],
      added: [],
      source: "trivy",
      maxFixedSeverity: "CRITICAL",
      evidenceUrls: ["https://avd.aquasec.com/nvd/cve-2026-55555"],
    });

    const [candidate] = rankLookupTargets([target], {
      advisories: impacts,
      releases: new Map(),
      now: NOW,
    });
    expect(candidate?.urgency).toBe("high");
    expect(candidate?.securityAdvisory).toEqual({
      ids: ["CVE-2026-55555"],
      maxSeverity: "CRITICAL",
      source: "trivy",
    });
    // CRITICAL fast-tracks to 0-day bake even though release is only 4 hours old.
    expect(candidate?.bake.state).toBe("ready");
    expect(candidate?.evidenceUrls).toContain(
      "https://avd.aquasec.com/nvd/cve-2026-55555",
    );
    expect(candidate?.evidenceUrls).toContain(
      "https://osv.dev/vulnerability/CVE-2026-55555",
    );
  });

  test("blocks and suppresses fast-track when target image introduces a new CVE", async () => {
    const target = makeDockerTarget({
      depName: "home-assistant/home-assistant",
      currentValue: "2026.11.3",
      currentDigest: OLD_DIGEST,
      newVersion: "2026.12.3",
      newDigest: NEW_DIGEST,
      releaseTimestamp: "2026-12-27T20:00:00.000Z",
    });
    const currentRef = `ghcr.io/home-assistant/home-assistant@${OLD_DIGEST}`;

    const runMixed: TrivyCommandRunner = async (args) => ({
      exitCode: 0,
      stdout:
        args.at(-1) === currentRef
          ? trivyReportJson([
              {
                VulnerabilityID: "CVE-2026-55555",
                PkgName: "orjson",
                InstalledVersion: "3.10.12",
                Severity: "CRITICAL",
              },
            ])
          : trivyReportJson([
              {
                VulnerabilityID: "CVE-2026-66666",
                PkgName: "aiohttp",
                InstalledVersion: "3.12.0",
                Severity: "HIGH",
                PrimaryURL: "https://avd.aquasec.com/nvd/cve-2026-66666",
              },
            ]),
    });

    const { impacts } = await scanDockerImageAdvisories([target], {
      runTrivy: runMixed,
      trivyDbMetadataPath: "/nonexistent/trivy/metadata.json",
    });
    expect(impacts.get(target)).toEqual({
      state: "assessed",
      fixed: ["CVE-2026-55555"],
      added: ["CVE-2026-66666"],
      source: "trivy",
      maxFixedSeverity: "CRITICAL",
      evidenceUrls: ["https://avd.aquasec.com/nvd/cve-2026-66666"],
    });

    const [candidate] = rankLookupTargets([target], {
      advisories: impacts,
      releases: new Map(),
      now: NOW,
    });
    expect(candidate?.securityAdvisory).toBeUndefined();
    expect(candidate?.bake.state).toBe("waiting");
    expect(candidate?.blockers).toContain(
      "The target introduces an advisory absent from the installed version (CVE-2026-66666).",
    );

    const runAddedOnly: TrivyCommandRunner = async (args) => ({
      exitCode: 0,
      stdout:
        args.at(-1) === currentRef
          ? trivyReportJson([])
          : trivyReportJson([
              {
                VulnerabilityID: "CVE-2026-77777",
                PkgName: "urllib3",
                InstalledVersion: "2.3.0",
                Severity: "HIGH",
              },
            ]),
    });
    const addedOnly = await scanDockerImageAdvisories([target], {
      runTrivy: runAddedOnly,
      trivyDbMetadataPath: "/nonexistent/trivy/metadata.json",
    });
    expect(addedOnly.impacts.get(target)).toEqual({
      state: "assessed",
      fixed: [],
      added: ["CVE-2026-77777"],
      source: "trivy",
    });
  });
});

describe("Trivy Docker image scan fail-soft and filtering", () => {
  test("keeps the image filter aligned with every managed OCI catalog entry", async () => {
    const file = new URL(
      "../../../../version-catalog/src/catalog.json",
      import.meta.url,
    );
    const catalog = FullCatalogSchema.parse(
      JSON.parse(await readFile(file, "utf8")),
    );
    const entries = catalog.entries.flatMap(
      ({ name, management, artifactType }) => {
        if (!management.managed || management.datasource !== "docker")
          return [];
        const { target } = makeDockerTarget({
          depName: management.packageName ?? name,
          registryUrl: management.registryUrl ?? "https://docker.io",
          currentValue: "1.0.0",
          newVersion: "1.1.0",
        });
        const expected =
          artifactType === "image" &&
          management.registryUrl !== "https://factory.talos.dev";
        expect(dockerImageRef(target, "current") !== undefined, name).toBe(
          expected,
        );
        return [name];
      },
    );
    expect(entries.length).toBeGreaterThan(0);
  });

  test("fails soft with a diagnostic warning when trivy binary is unavailable", async () => {
    const target = makeDockerTarget({
      depName: "home-assistant/home-assistant",
      currentValue: "2026.11.3",
      currentDigest: OLD_DIGEST,
      newVersion: "2026.12.3",
      newDigest: NEW_DIGEST,
    });
    const { impacts, warnings } = await scanDockerImageAdvisories([target], {
      runTrivy: missingTrivyRunner,
      trivyDbMetadataPath: "/nonexistent/trivy/metadata.json",
    });
    expect(impacts.size).toBe(0);
    expect(warnings).toEqual([
      "Trivy image vulnerability scanner is unavailable; skipped Docker image CVE scan.",
    ]);
  });

  test("fails soft per image when trivy returns a non-zero exit code", async () => {
    const target = makeDockerTarget({
      depName: "home-assistant/home-assistant",
      currentValue: "2026.11.3",
      currentDigest: OLD_DIGEST,
      newVersion: "2026.12.3",
      newDigest: NEW_DIGEST,
    });

    const { impacts, warnings } = await scanDockerImageAdvisories([target], {
      runTrivy: failingTrivyRunner,
      trivyDbMetadataPath: "/nonexistent/trivy/metadata.json",
    });
    expect(impacts.size).toBe(0);
    expect(warnings).toEqual([
      "Trivy image CVE scan failed for 2 of 2 image references (0 timed out, 2 command failures, 0 invalid reports).",
    ]);
  });

  test("counts malformed reports per unique image without leaking their content", async () => {
    const target = makeDockerTarget({
      depName: "library/nginx",
      currentValue: "1.31.0",
      newVersion: "1.31.1",
    });
    const result = await scanDockerImageAdvisories([target, target], {
      runTrivy: () =>
        Promise.resolve({ exitCode: 0, stdout: "malformed fixture" }),
    });
    expect(result.warnings).toEqual([
      "Trivy image CVE scan failed for 2 of 2 image references (0 timed out, 0 command failures, 2 invalid reports).",
    ]);
  });

  test("skips OCI Helm charts and non-catalog Docker targets", async () => {
    const chartTarget = makeDockerTarget({
      depName: "kueue",
      packageName: "kueue/charts/kueue",
      registryUrl: "https://registry.k8s.io",
      currentValue: "0.20.8",
      newVersion: "0.20.9",
    });
    const ghcrCharts = [
      "argoproj/argo-helm/argo-cd",
      "grafana/helm-charts/pyroscope",
      "itzg/minecraft-server-charts/mc-router",
    ].map((depName) =>
      makeDockerTarget({
        depName,
        registryUrl: "https://ghcr.io/",
        currentValue: "1.0.0",
        newVersion: "1.1.0",
      }),
    );
    const dockerfileTarget = makeDockerTarget({
      depName: "library/nginx",
      filePath: "packages/example/Dockerfile",
      currentValue: "1.31.10-alpine",
      newVersion: "1.31.11-alpine",
    });
    let calls = 0;
    const runTrivy: TrivyCommandRunner = async () => {
      calls += 1;
      return { exitCode: 0, stdout: '{"SchemaVersion":2}' };
    };

    const { impacts, warnings } = await scanDockerImageAdvisories(
      [chartTarget, ...ghcrCharts, dockerfileTarget],
      { runTrivy },
    );
    expect(calls).toBe(0);
    expect(impacts.size).toBe(0);
    expect(warnings).toEqual([]);
  });
});
