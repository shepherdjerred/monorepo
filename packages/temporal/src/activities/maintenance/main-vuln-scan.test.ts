import { describe, expect, test } from "vitest";
import { reportSubject } from "#shared/reports/report-presentation.ts";
import { ReportEnvelopeV1Schema } from "#shared/reports/report.ts";
import {
  buildTrivyImageScanCommand,
  parseTrivyReport,
  scanClusterImages,
} from "./main-vuln-scan.ts";
import {
  buildMainVulnScanActivityResult,
  buildScanExcerpt,
  createInMemoryVulnSpillStore,
  MAIN_VULN_SCAN_SPILL_BUCKET,
  MAX_INLINE_FIXABLE_IMAGE_VULNS,
  readSpilledClusterImageVulnerabilities,
} from "./vuln/spill.ts";
import {
  buildMainVulnScanFailureReport,
  buildMainVulnScanReport,
  countCriticalVulnerabilities,
  mainVulnFindingFingerprint,
  type ClusterImageRef,
  type MainVulnScanResult,
} from "#shared/reports/main-vuln-scan-report.ts";

// Mirrors the real `trivy fs --format json --severity HIGH,CRITICAL` shape:
// Results keyed by Target, Vulnerabilities omitted entirely on clean targets.
const TRIVY_FIXTURE = JSON.stringify({
  SchemaVersion: 2,
  ArtifactName: ".",
  Results: [
    {
      Target: "bun.lock",
      Class: "lang-pkgs",
      Type: "bun",
      Vulnerabilities: [
        {
          VulnerabilityID: "CVE-2026-1234",
          PkgName: "left-pad",
          InstalledVersion: "1.3.0",
          FixedVersion: "1.3.1",
          Severity: "CRITICAL",
          Title: "left-pad arbitrary code execution",
          PrimaryURL: "https://avd.aquasec.com/nvd/cve-2026-1234",
        },
        {
          VulnerabilityID: "CVE-2026-5678",
          PkgName: "chalk",
          InstalledVersion: "5.0.0",
          Severity: "HIGH",
        },
      ],
    },
    { Target: "packages/example/requirements.txt", Class: "lang-pkgs" },
  ],
});

describe("parseTrivyReport", () => {
  test("maps Results[].Vulnerabilities[] to typed findings", () => {
    const vulnerabilities = parseTrivyReport(TRIVY_FIXTURE);
    expect(vulnerabilities).toEqual([
      {
        vulnerabilityId: "CVE-2026-1234",
        pkgName: "left-pad",
        installedVersion: "1.3.0",
        fixedVersion: "1.3.1",
        severity: "CRITICAL",
        target: "bun.lock",
        title: "left-pad arbitrary code execution",
        primaryUrl: "https://avd.aquasec.com/nvd/cve-2026-1234",
      },
      {
        vulnerabilityId: "CVE-2026-5678",
        pkgName: "chalk",
        installedVersion: "5.0.0",
        severity: "HIGH",
        target: "bun.lock",
      },
    ]);
  });

  test("a clean scan (no Results) parses to zero findings", () => {
    // Real trivy 0.72.0 output for a clean filesystem scan: the envelope is
    // present and `Results` is omitted entirely (captured from the pinned
    // binary in the worker image).
    const cleanScan = JSON.stringify({
      SchemaVersion: 2,
      Trivy: { Version: "0.72.0" },
      ArtifactName: "/probe",
      ArtifactType: "filesystem",
    });
    expect(parseTrivyReport(cleanScan)).toEqual([]);
    expect(parseTrivyReport(JSON.stringify({ SchemaVersion: 2 }))).toEqual([]);
  });

  test("refuses drifted top-level output instead of reading it as clean", () => {
    // The fail-open this guards: valid JSON whose contract drifted would
    // otherwise yield zero findings, publishing a false `clear` report and
    // resolving a live critical alert.
    expect(() => parseTrivyReport("{}")).toThrow();
    expect(() =>
      parseTrivyReport(JSON.stringify({ SchemaVersion: 3, Results: [] })),
    ).toThrow();
    expect(() =>
      parseTrivyReport(
        JSON.stringify({ Findings: [], Trivy: { Version: "0.72.0" } }),
      ),
    ).toThrow();
  });

  test("rejects a severity outside the requested HIGH/CRITICAL set", () => {
    const drifted = JSON.stringify({
      // Envelope present, so this asserts severity rejection specifically and
      // not merely a missing SchemaVersion.
      SchemaVersion: 2,
      Results: [
        {
          Target: "bun.lock",
          Vulnerabilities: [
            {
              VulnerabilityID: "CVE-2026-9999",
              PkgName: "x",
              InstalledVersion: "1.0.0",
              Severity: "MEDIUM",
            },
          ],
        },
      ],
    });
    expect(() => parseTrivyReport(drifted)).toThrow();
  });

  test("rejects non-JSON output instead of returning empty", () => {
    expect(() => parseTrivyReport("not json")).toThrow();
  });
});

describe("buildScanExcerpt", () => {
  test("summarizes findings and stays inside the receipt bound", () => {
    const vulnerabilities = parseTrivyReport(TRIVY_FIXTURE);
    const excerpt = buildScanExcerpt(vulnerabilities);
    expect(excerpt).toContain("2 HIGH/CRITICAL:");
    expect(excerpt).toContain("CRITICAL CVE-2026-1234 left-pad@1.3.0");
    expect(excerpt.length).toBeLessThanOrEqual(2000);
  });

  test("names the clean state explicitly", () => {
    expect(buildScanExcerpt([])).toBe("0 HIGH/CRITICAL vulnerabilities");
  });

  test("never exceeds the receipt bound on a noisy scan", () => {
    const many = Array.from({ length: 200 }, (_, index) => ({
      vulnerabilityId: `CVE-2026-${String(index)}`,
      pkgName: "pkg",
      installedVersion: "1.0.0",
      severity: "HIGH" as const,
      target: "bun.lock",
    }));
    expect(buildScanExcerpt(many).length).toBeLessThanOrEqual(2000);
  });
});

function scanResult(
  vulnerabilities: MainVulnScanResult["vulnerabilities"],
): MainVulnScanResult {
  return {
    observedAt: "2026-08-23T12:00:00.000Z",
    repoSha: "d9ea9584e0123456789abcdef0123456789abcde",
    command: "trivy fs --format json .",
    exitCode: 0,
    vulnerabilities,
    excerpt: buildScanExcerpt(vulnerabilities),
  };
}

describe("buildMainVulnScanReport", () => {
  test("a clean scan is a clear, complete report with zero findings", () => {
    const report = buildMainVulnScanReport(
      "2026-08-23T11:55:00.000Z",
      scanResult([]),
    );
    expect(report.verdict).toBe("clear");
    expect(report.execution).toBe("complete");
    expect(report.findings).toEqual([]);
    expect(report.actions).toEqual([]);
    expect(report.checks).toHaveLength(1);
    expect(report.checks[0]?.status).toBe("passed");
    expect(report.headline).toContain("no HIGH/CRITICAL");
  });

  test("findings map HIGH to warning and CRITICAL to critical", () => {
    const report = buildMainVulnScanReport(
      "2026-08-23T11:55:00.000Z",
      scanResult(parseTrivyReport(TRIVY_FIXTURE)),
    );
    expect(report.verdict).toBe("attention");
    expect(report.findings.map((finding) => finding.severity)).toEqual([
      "critical",
      "warning",
    ]);
    expect(report.findings[0]?.section).toBe("Critical vulnerabilities");
    expect(report.findings[1]?.section).toBe("High vulnerabilities");
    expect(report.findings[0]?.summary).toBe(
      "CVE-2026-1234: left-pad@1.3.0 (CRITICAL)",
    );
    expect(report.findings[0]?.detail).toContain("Fixed in: 1.3.1");
    expect(report.findings[1]?.detail).toContain(
      "No fixed version published yet",
    );
    // Every finding cites the single scan receipt.
    for (const finding of report.findings) {
      expect(finding.evidenceReceiptIds).toEqual(["trivy-scan"]);
    }
    expect(report.evidence[0]?.id).toBe("trivy-scan");
    expect(report.evidence[0]?.command).toContain("trivy fs");
    expect(report.headline).toContain("1 CRITICAL and 1 HIGH");
  });

  test("critical count feeds the alert decision", () => {
    expect(
      countCriticalVulnerabilities(scanResult(parseTrivyReport(TRIVY_FIXTURE))),
    ).toBe(1);
    expect(countCriticalVulnerabilities(scanResult([]))).toBe(0);
  });

  test("groups repeated lockfile findings while preserving every target and installed version", () => {
    const [critical] = parseTrivyReport(TRIVY_FIXTURE);
    if (critical === undefined) throw new Error("Missing critical fixture");
    const result = scanResult([
      { ...critical, target: "plugin/core/gradle.lockfile" },
      { ...critical, target: "plugin/dist/gradle.lockfile" },
      { ...critical, installedVersion: "1.2.0", target: "bun.lock" },
    ]);
    const report = buildMainVulnScanReport("2026-08-23T11:55:00.000Z", result);
    expect(report.findings).toHaveLength(2);
    expect(report.findings[0]?.detail).toContain(
      "Targets (2): plugin/core/gradle.lockfile, plugin/dist/gradle.lockfile",
    );
    expect(report.findings[1]?.summary).toContain("left-pad@1.2.0");
    expect(report.headline).toContain("2 CRITICAL and 0 HIGH");
    expect(report.headline).toContain("3 affected package/target rows");
    expect(countCriticalVulnerabilities(result)).toBe(2);
  });

  test("attaches remediation PR metadata while keeping critical findings active until main scans clean", () => {
    const result = scanResult(parseTrivyReport(TRIVY_FIXTURE));
    const report = buildMainVulnScanReport("2026-08-23T11:55:00.000Z", result, {
      outcome: "pr-created",
      prUrl: "https://github.com/shepherdjerred/monorepo/pull/701",
      branchName: "chore/vuln-remediation-12345678",
      commitSha: "1234567890ab",
      autoMergeEnabled: false,
      changedFiles: ["bun.lock"],
      resolvedCount: 1,
      unresolvedCount: 1,
      summary: "Addressed 1/2 advisories.",
    });
    const envelope = ReportEnvelopeV1Schema.parse({
      ...report,
      schemaVersion: 1,
      reportRunId: "main-vuln-scan:run-1",
      completedAt: "2026-08-23T12:05:00.000Z",
      provenance: {
        ...report.provenance,
        workflowId: "wf-1",
        runId: "run-1",
      },
    });
    expect(envelope.verdict).toBe("attention");
    expect(countCriticalVulnerabilities(result)).toBe(1);
    expect(envelope.remediation?.prUrl).toBe(
      "https://github.com/shepherdjerred/monorepo/pull/701",
    );

    const highOnly = scanResult([
      {
        vulnerabilityId: "CVE-2026-5678",
        pkgName: "chalk",
        installedVersion: "5.0.0",
        fixedVersion: "5.0.1",
        severity: "HIGH",
        target: "bun.lock",
      },
    ]);
    const highReport = buildMainVulnScanReport(
      "2026-08-23T11:55:00.000Z",
      highOnly,
      {
        outcome: "pr-created",
        prUrl: "https://github.com/shepherdjerred/monorepo/pull/702",
        autoMergeEnabled: false,
        changedFiles: ["bun.lock"],
        resolvedCount: 1,
        unresolvedCount: 0,
        summary: "Addressed 1/1 advisories.",
      },
    );
    const highEnvelope = ReportEnvelopeV1Schema.parse({
      ...highReport,
      schemaVersion: 1,
      reportRunId: "main-vuln-scan:run-2",
      completedAt: "2026-08-23T12:05:00.000Z",
      provenance: {
        ...highReport.provenance,
        workflowId: "wf-2",
        runId: "run-2",
      },
    });
    expect(highEnvelope.verdict).toBe("changed");
    expect(reportSubject(highEnvelope)).toBe(
      "Security scan: Vulnerability fix PR opened",
    );
  });
});

describe("buildMainVulnScanFailureReport", () => {
  test("a failed scan reports failed execution with the error excerpt", () => {
    const report = buildMainVulnScanFailureReport(
      "2026-08-23T11:55:00.000Z",
      "2026-08-23T12:00:00.000Z",
      new Error("trivy exited 1: DB is corrupted"),
    );
    expect(report.execution).toBe("failed");
    expect(report.verdict).toBe("inconclusive");
    expect(report.checks[0]?.status).toBe("failed");
    expect(report.evidence[0]?.excerpt).toContain("DB is corrupted");
  });
});

describe("scanClusterImages", () => {
  const FIRST_PARTY: ClusterImageRef = {
    imageRef: `docker.io/shepherdjerred/temporal-worker@sha256:${"a".repeat(64)}`,
    repository: "docker.io/shepherdjerred/temporal-worker",
    digest: `sha256:${"a".repeat(64)}`,
    isFirstParty: true,
  };
  const THIRD_PARTY: ClusterImageRef = {
    imageRef: `ghcr.io/siderolabs/talos@sha256:${"b".repeat(64)}`,
    repository: "ghcr.io/siderolabs/talos",
    digest: `sha256:${"b".repeat(64)}`,
    isFirstParty: false,
  };

  test("uses --pkg-types os for first-party and os,library for third-party images", () => {
    const firstCmd = buildTrivyImageScanCommand(FIRST_PARTY);
    const thirdCmd = buildTrivyImageScanCommand(THIRD_PARTY);
    expect(firstCmd).toContain("--image-src");
    expect(firstCmd).toContain("remote");
    expect(
      firstCmd.slice(
        firstCmd.indexOf("--pkg-types"),
        firstCmd.indexOf("--pkg-types") + 2,
      ),
    ).toEqual(["--pkg-types", "os"]);
    expect(
      thirdCmd.slice(
        thirdCmd.indexOf("--pkg-types"),
        thirdCmd.indexOf("--pkg-types") + 2,
      ),
    ).toEqual(["--pkg-types", "os,library"]);
  });

  test("nonzero exit never marks a partial image as scanned even with valid output", async () => {
    const result = await scanClusterImages([FIRST_PARTY], undefined, {
      cache: new Map(),
      trivyDbUpdatedAt: "fixture",
      runImageScan: async () => ({
        exitCode: 1,
        stdout: JSON.stringify({ SchemaVersion: 2, Results: [] }),
      }),
    });
    expect(result.scannedImageCount).toBe(0);
    expect(result.warnings[0]).toContain("exit code 1");
  });

  test("caches per (digest, trivyDbUpdatedAt), forwards DOCKER_CONFIG, and warns on unreachable images", async () => {
    const cache = new Map();
    const calls: {
      cmd: readonly string[];
      dockerConfig: string | undefined;
    }[] = [];
    const runImageScan = async (
      cmd: readonly string[],
      env: Record<string, string>,
    ) => {
      calls.push({ cmd, dockerConfig: env["DOCKER_CONFIG"] });
      const ref = cmd.at(-1);
      if (ref === THIRD_PARTY.imageRef) {
        throw new Error("registry 429 rate limited");
      }
      return {
        exitCode: 0,
        stdout: JSON.stringify({
          SchemaVersion: 2,
          Results: [
            {
              Target: "debian 12.8",
              Vulnerabilities: [
                {
                  VulnerabilityID: "CVE-2026-4444",
                  PkgName: "openssl",
                  InstalledVersion: "3.0.1",
                  FixedVersion: "3.0.2",
                  Severity: "CRITICAL",
                },
              ],
            },
          ],
        }),
      };
    };

    const first = await scanClusterImages(
      [FIRST_PARTY, THIRD_PARTY],
      undefined,
      {
        runImageScan,
        cache,
        trivyDbUpdatedAt: "2026-12-26T00:00:00Z",
        env: { DOCKER_CONFIG: "/etc/docker-auth" },
      },
    );
    expect(first.scannedImageCount).toBe(1);
    expect(first.warnings).toHaveLength(1);
    expect(first.warnings[0]).toContain("ghcr.io/siderolabs/talos");
    expect(first.vulnerabilities).toEqual([
      expect.objectContaining({
        vulnerabilityId: "CVE-2026-4444",
        source: "image",
        imageRepo: FIRST_PARTY.repository,
        imageDigest: FIRST_PARTY.digest,
      }),
    ]);
    expect(calls[0]?.dockerConfig).toBe("/etc/docker-auth");

    // Second run with the same DB UpdatedAt hits cache for FIRST_PARTY.
    calls.length = 0;
    const second = await scanClusterImages([FIRST_PARTY], undefined, {
      runImageScan,
      cache,
      trivyDbUpdatedAt: "2026-12-26T00:00:00Z",
    });
    expect(calls).toHaveLength(0);
    expect(second.scannedImageCount).toBe(1);
    expect(second.vulnerabilities).toHaveLength(1);

    expect(mainVulnFindingFingerprint(second.vulnerabilities[0]!)).toBe(
      "trivy:img:CVE-2026-4444:openssl:docker.io/shepherdjerred/temporal-worker",
    );
  });
});

describe("cluster-image vulnerability S3 spill", () => {
  test("spills >1 MB of cluster-image CVEs to SeaweedFS S3 and keeps activity result well under 512 KB with exact counts", async () => {
    const { store, objects } = createInMemoryVulnSpillStore();
    const imageVulnerabilities: MainVulnScanResult["vulnerabilities"] =
      Array.from({ length: 2500 }, (_, index) => ({
        vulnerabilityId: `CVE-2026-${String(10_000 + index)}`,
        pkgName: `libpkg-${String(index % 50)}`,
        installedVersion: "1.0.0",
        ...(index % 3 === 0 ? { fixedVersion: "1.0.1" } : {}),
        severity: index % 10 === 0 ? "CRITICAL" : "HIGH",
        target: "debian 12.8",
        title: `Detailed upstream advisory description ${"x".repeat(250)}`,
        primaryUrl: `https://avd.aquasec.com/nvd/cve-2026-${String(10_000 + index)}`,
        source: "image",
        imageRepo: `ghcr.io/example/service-${String(index % 40)}`,
        imageDigest: `sha256:${String(index % 40).padStart(64, "a")}`,
      }));
    const fsVulnerabilities = [
      {
        vulnerabilityId: "CVE-2026-0001",
        pkgName: "left-pad",
        installedVersion: "1.3.0",
        fixedVersion: "1.3.1",
        severity: "CRITICAL" as const,
        target: "bun.lock",
        source: "fs" as const,
      },
    ];

    const rawBytes = Buffer.byteLength(
      JSON.stringify([...fsVulnerabilities, ...imageVulnerabilities]),
    );
    expect(rawBytes).toBeGreaterThan(1_000_000);

    const result = await buildMainVulnScanActivityResult({
      observedAt: "2026-12-26T12:00:00.000Z",
      repoSha: "d9ea9584e0123456789abcdef0123456789abcde",
      command: "trivy fs --format json .",
      exitCode: 0,
      fsVulnerabilities,
      imageVulnerabilities,
      scannedImageCount: 40,
      warnings: [],
      spillStore: store,
    });

    const packedBytes = Buffer.byteLength(JSON.stringify(result));
    expect(packedBytes).toBeLessThan(50_000);
    expect(objects.size).toBe(1);
    expect(result.imageVulnerabilitiesRef).toMatchObject({
      bucket: MAIN_VULN_SCAN_SPILL_BUCKET,
      totalCount: 2500,
      criticalCount: 250,
      highCount: 2250,
      groupedCount: 2500,
      criticalGroupCount: 250,
      highGroupCount: 2250,
    });
    // Keeps all FS vulnerabilities plus a bounded fixable image subset inline.
    expect(result.vulnerabilities.filter((v) => v.source === "fs")).toEqual(
      fsVulnerabilities,
    );
    expect(
      result.vulnerabilities.filter((v) => v.source === "image"),
    ).toHaveLength(MAX_INLINE_FIXABLE_IMAGE_VULNS);
    expect(countCriticalVulnerabilities(result)).toBe(251);

    // Round-trip read recovers every spilled vulnerability.
    const hydrated = await readSpilledClusterImageVulnerabilities(
      result.imageVulnerabilitiesRef!,
      store,
    );
    expect(hydrated).toEqual(imageVulnerabilities);

    // Report counts stay exact and findings stay bounded.
    const report = buildMainVulnScanReport("2026-12-26T11:55:00.000Z", result);
    expect(report.headline).toContain("251 CRITICAL and 2250 HIGH");
    expect(report.headline).toContain("2501 affected package/target rows");
    expect(report.findings).toHaveLength(1 + MAX_INLINE_FIXABLE_IMAGE_VULNS);
    expect(report.limitations.join("\n")).toContain(
      `s3://${MAIN_VULN_SCAN_SPILL_BUCKET}/${result.imageVulnerabilitiesRef!.key}`,
    );
  });
});
