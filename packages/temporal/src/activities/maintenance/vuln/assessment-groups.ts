import { createHash } from "node:crypto";
import { publicExposureForCandidate } from "@shepherdjerred/ops-model/renovate-exposure.ts";
import type { MainVulnScanVulnerability as Observation } from "#shared/reports/main-vuln-scan-report.ts";

export type ThreatData = {
  kev?: Set<string> | undefined;
  epss?: Map<string, number> | undefined;
  proposals?:
    | readonly { number: number; title: string; headRef: string }[]
    | undefined;
};
export function digest(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function exposure(row: Observation) {
  return publicExposureForCandidate({
    targets: [
      {
        manager: "trivy",
        datasource: null,
        packageName: row.imageRepo ?? row.pkgName,
        filePath: row.imageRepo === undefined ? row.target : "",
        currentValue: row.installedVersion,
        targetValue: row.fixedVersion ?? "unknown",
        currentVersion: row.installedVersion,
        targetVersion: row.fixedVersion ?? null,
        currentDigest: row.imageDigest ?? null,
        digest: null,
      },
    ],
  });
}

function groupEvidence(
  rows: Observation[],
  sample: Observation,
  fp: string,
  feeds: ThreatData,
) {
  const ids = [...new Set(rows.map((row) => row.vulnerabilityId))].sort();
  const kev = ids.filter((id) => feeds.kev?.has(id) === true);
  const highProbability = ids.filter((id) => (feeds.epss?.get(id) ?? 0) >= 0.1);
  const hints = [...new Set(rows.flatMap((row) => exposure(row)))].sort();
  const critical = rows.some((row) => row.severity === "CRITICAL");
  const targets = [
    ...new Set(rows.map((row) => row.imageRepo ?? row.target)),
  ].sort();
  const fixes = [
    ...new Set(
      rows.flatMap((row) =>
        row.fixedVersion === undefined ? [] : [row.fixedVersion],
      ),
    ),
  ].sort();
  const source = sample.source ?? "fs";
  const packages = [...new Set(rows.map((r) => r.pkgName))].sort();
  const evidence = {
    source,
    packages,
    targets,
    workloads: [...new Set(rows.flatMap((row) => row.workloads ?? []))].sort(),
    possibleRenovatePRs: feeds.proposals
      ?.filter(
        (pr) =>
          pr.headRef.startsWith("renovate/") &&
          pr.title
            .toLowerCase()
            .split(/\s+/u)
            .some((part) => packages.includes(part) || targets.includes(part)),
      )
      .map((pr) => pr.number)
      .sort((a, b) => a - b),
    fixes,
    critical,
    kev,
    highProbability,
    publicExposureHints: hints,
    advisories: ids,
    installedVersions: [...new Set(rows.map((r) => r.installedVersion))].sort(),
  };
  const deployments = rows
    .map((r) =>
      JSON.stringify([
        r.pkgName,
        r.vulnerabilityId,
        r.imageDigest,
        r.imageRepo,
        r.target,
        r.title,
        r.installedVersion,
        r.fixedVersion,
        r.severity,
      ]),
    )
    .sort();
  const priority =
    (kev.length > 0 ? 8 : 0) +
    (critical ? 4 : 0) +
    (highProbability.length > 0 ? 2 : 0) +
    (hints.length > 0 ? 1 : 0);
  const key = digest([
    "assessment-v1",
    fp,
    evidence,
    deployments,
    feeds.kev !== undefined,
    feeds.epss !== undefined,
  ]);
  return { fp, key, evidence, priority, rows };
}
export type AssessmentGroup = ReturnType<typeof groupEvidence>;

export function assessmentGroups(
  rows: Observation[],
  feeds: ThreatData,
): AssessmentGroup[] {
  const groups = new Map<string, Observation[]>();
  for (const row of rows) {
    // Do not assume that images with the same package share a base image or fix.
    // A deployed image is upgraded as one artifact. A lockfile can contain
    // many separately actionable dependency upgrades.
    const fp =
      "triage:" +
      digest(
        row.imageRepo === undefined
          ? [row.source ?? "fs", row.target, row.pkgName]
          : ["image", row.imageRepo],
      );
    const existing = groups.get(fp);
    if (existing === undefined) groups.set(fp, [row]);
    else existing.push(row);
  }
  const result: AssessmentGroup[] = [];
  for (const [fp, items] of groups) {
    const first = items[0];
    if (first !== undefined)
      result.push(groupEvidence(items, first, fp, feeds));
  }
  return result.sort(
    (a, b) => b.priority - a.priority || a.fp.localeCompare(b.fp),
  );
}
