import type {
  AttackSurfaceMap,
  DeleteResult,
  FindingDetail,
  FindingSeverity,
  FindingSummary,
  LearningSummary,
  PointConnectionSummary,
  ProjectSummary,
  ScanSummary,
  SecurityPointDetail,
  SecurityPointSummary,
  SubmoduleSummary,
} from "@shepherdjerred/security/contract";
import { SECURITY_EXIT } from "./options.ts";

export type SecurityResult = {
  readonly exitCode: number;
  readonly json: unknown;
  readonly text: string;
};

export function ok(json: unknown, text: string): SecurityResult {
  return { exitCode: SECURITY_EXIT.ok, json, text };
}

export type SecuritySummaryReport = {
  readonly project: ProjectSummary;
  readonly kpis: AttackSurfaceMap["kpis"];
  readonly submodules: readonly {
    readonly slug: string;
    readonly name: string;
    readonly exposure: string;
    readonly coveragePercent: number;
    readonly verifiedCount: number;
    readonly staleCount: number;
    readonly unverifiedCount: number;
    readonly totalCount: number;
    readonly openFindingCount: number;
  }[];
  readonly openFindingsBySeverity: Readonly<Record<FindingSeverity, number>> & {
    readonly total: number;
  };
  readonly recentScans: readonly ScanSummary[];
  readonly learningsCount: number;
};

export function formatSummary(report: SecuritySummaryReport): string {
  const { project, kpis, openFindingsBySeverity, recentScans, learningsCount } =
    report;
  const lines = [
    `${project.name} (${project.slug})`,
    `Coverage: ${String(kpis.verifiedPercent)}% verified (${String(kpis.verifiedPoints)}/${String(kpis.totalPoints)} points; ${String(kpis.stalePoints)} stale, ${String(kpis.unverifiedPoints)} unverified)`,
    `Open findings: ${String(openFindingsBySeverity.total)} (critical=${String(openFindingsBySeverity.critical)}, high=${String(openFindingsBySeverity.high)}, medium=${String(openFindingsBySeverity.medium)}, low=${String(openFindingsBySeverity.low)}, info=${String(openFindingsBySeverity.info)})`,
    `Learnings: ${String(learningsCount)} | Scans: ${String(project.scanCount)}`,
  ];
  if (report.submodules.length > 0) {
    lines.push("Submodules:");
    for (const sub of report.submodules) {
      lines.push(
        `  - ${sub.slug} [${sub.exposure}] ${String(sub.coveragePercent)}% (${String(sub.verifiedCount)}/${String(sub.totalCount)} verified, ${String(sub.staleCount)} stale, ${String(sub.openFindingCount)} open findings)`,
      );
    }
  }
  if (recentScans.length > 0) {
    lines.push("Recent scans:");
    for (const scan of recentScans) {
      const commit = scan.commit === null ? "" : ` @${scan.commit.slice(0, 8)}`;
      lines.push(
        `  - ${scan.startedAt.slice(0, 10)} [${scan.kind}] ${scan.title}${commit}`,
      );
    }
  }
  return lines.join("\n");
}

export function formatProject(project: ProjectSummary): string {
  const lines = [
    `${project.slug} — ${project.name}`,
    `  points: ${String(project.pointCount)} (${String(project.verifiedPointCount)} verified, ${String(project.stalePointCount)} stale, ${String(project.unverifiedPointCount)} unverified)`,
    `  findings: ${String(project.openFindingCount)} open (${String(project.highCriticalFindingCount)} high/critical) | scans: ${String(project.scanCount)} | learnings: ${String(project.learningCount)}`,
  ];
  if (project.repoUrl !== null) lines.push(`  repo: ${project.repoUrl}`);
  return lines.join("\n");
}

export function formatProjectList(projects: readonly ProjectSummary[]): string {
  if (projects.length === 0) return "No security projects found.";
  return projects
    .map(
      (p) =>
        `${p.slug}\t${p.name}\t${String(p.verifiedPointCount)}/${String(p.pointCount)} verified\t${String(p.openFindingCount)} open findings`,
    )
    .join("\n");
}

export function formatSubmodule(sub: SubmoduleSummary): string {
  const globs =
    sub.pathGlobs.length > 0 ? ` globs=${sub.pathGlobs.join(",")}` : "";
  return `${sub.slug} (${sub.name}) [${sub.exposure}] ${String(sub.verifiedPointCount)}/${String(sub.pointCount)} verified, ${String(sub.stalePointCount)} stale, ${String(sub.openFindingCount)} open findings${globs}`;
}

export function formatSubmoduleList(subs: readonly SubmoduleSummary[]): string {
  if (subs.length === 0) return "No submodules found.";
  return subs.map((sub) => formatSubmodule(sub)).join("\n");
}

export function formatPoint(point: SecurityPointSummary): string {
  const loc =
    point.lineStart === null
      ? point.filePath
      : point.lineEnd === null
        ? `${point.filePath}:${String(point.lineStart)}`
        : `${point.filePath}:${String(point.lineStart)}-${String(point.lineEnd)}`;
  const sym = point.symbol === null ? "" : `#${point.symbol}`;
  return `${point.id}\t[${point.status}]\t${point.submoduleSlug}/${point.lane}\t${point.title}\t(${loc}${sym})`;
}

export function formatPointList(
  points: readonly SecurityPointSummary[],
): string {
  if (points.length === 0) return "No security points found.";
  return points.map((point) => formatPoint(point)).join("\n");
}

export function formatPointDetail(point: SecurityPointDetail): string {
  const lines = [
    `${point.title} (${point.id})`,
    `  project: ${point.projectSlug} / submodule: ${point.submoduleSlug} / lane: ${point.lane}`,
    `  key: ${point.key}`,
    `  file: ${point.filePath}${point.symbol === null ? "" : `#${point.symbol}`}`,
    `  status: ${point.status}${point.verifiedCommit === null ? "" : ` @${point.verifiedCommit}`}`,
  ];
  if (point.description !== "")
    lines.push(`  description: ${point.description}`);
  if (point.notes !== "") lines.push(`  notes: ${point.notes}`);
  if (point.outgoing.length > 0) {
    lines.push("  outgoing:");
    for (const c of point.outgoing) {
      lines.push(`    -> [${c.relation}] ${c.toPointTitle} (${c.toPointId})`);
    }
  }
  if (point.incoming.length > 0) {
    lines.push("  incoming:");
    for (const c of point.incoming) {
      lines.push(
        `    <- [${c.relation}] ${c.fromPointTitle} (${c.fromPointId})`,
      );
    }
  }
  if (point.findings.length > 0) {
    lines.push("  findings:");
    for (const f of point.findings) {
      lines.push(
        `    - ${f.identifier} [${f.severity}/${f.status}] ${f.title}`,
      );
    }
  }
  return lines.join("\n");
}

export function formatConnection(conn: PointConnectionSummary): string {
  return `${conn.id}: ${conn.fromPointTitle} --[${conn.relation}]--> ${conn.toPointTitle}`;
}

export function formatFindingSummary(finding: FindingSummary): string {
  const sub = finding.submoduleSlug ?? "-";
  return `${finding.identifier}\t[${finding.severity}/${finding.status}]\t${finding.projectSlug}/${sub}\t${finding.category}\t${finding.title}`;
}

export function formatFindingList(findings: readonly FindingSummary[]): string {
  if (findings.length === 0) return "No findings found.";
  return findings.map((finding) => formatFindingSummary(finding)).join("\n");
}

export function formatFindingDetail(finding: FindingDetail): string {
  const lines = [
    `${finding.identifier} [${finding.severity}/${finding.status}] ${finding.title}`,
    `  project: ${finding.projectSlug}${finding.submoduleSlug === null ? "" : ` / submodule: ${finding.submoduleSlug}`}`,
    `  category: ${finding.category}${finding.cwe === null ? "" : ` (${finding.cwe})`} | repro: ${finding.reproductionStatus}`,
  ];
  if (finding.fingerprint !== null)
    lines.push(`  fingerprint: ${finding.fingerprint}`);
  if (finding.commit !== null) lines.push(`  commit: ${finding.commit}`);
  if (finding.trackerIssueKey !== null)
    lines.push(`  tracker: ${finding.trackerIssueKey}`);
  if (finding.impact !== "") lines.push(`  impact: ${finding.impact}`);
  if (finding.description !== "")
    lines.push(`  description: ${finding.description}`);
  if (finding.reproduction !== "")
    lines.push(`  reproduction: ${finding.reproduction}`);
  if (finding.notes !== "") lines.push(`  notes: ${finding.notes}`);
  if (finding.points.length > 0) {
    lines.push(`  points (${String(finding.points.length)}):`);
    for (const p of finding.points) {
      lines.push(`    - ${p.id} ${p.title} (${p.filePath})`);
    }
  }
  return lines.join("\n");
}

export function formatScan(scan: ScanSummary): string {
  const commit =
    scan.commit === null ? "" : ` commit=${scan.commit.slice(0, 8)}`;
  const pr = scan.prNumber === null ? "" : ` pr=#${String(scan.prNumber)}`;
  const lines = [
    `${scan.id}\t${scan.startedAt.slice(0, 10)}\t[${scan.kind}]\t${scan.title}${commit}${pr}`,
  ];
  if (scan.scope !== "") lines.push(`  scope: ${scan.scope}`);
  if (scan.summary !== "") lines.push(`  summary: ${scan.summary}`);
  return lines.join("\n");
}

export function formatScanList(scans: readonly ScanSummary[]): string {
  if (scans.length === 0) return "No scans found.";
  return scans.map((scan) => formatScan(scan)).join("\n");
}

export function formatLearning(learning: LearningSummary): string {
  const tags = learning.tags.length > 0 ? ` [${learning.tags.join(", ")}]` : "";
  const sub =
    learning.submoduleSlug === null ? "" : ` (${learning.submoduleSlug})`;
  return `${learning.id} ${learning.title}${sub}${tags}\n  ${learning.body}`;
}

export function formatLearningList(
  learnings: readonly LearningSummary[],
): string {
  if (learnings.length === 0) return "No learnings found.";
  return learnings.map((learning) => formatLearning(learning)).join("\n");
}

export type StaleCommandReport = {
  readonly projectSlug: string;
  readonly repoRoot: string;
  readonly stalePoints: readonly SecurityPointSummary[];
  readonly changedFilesByCommit: Readonly<Record<string, readonly string[]>>;
  readonly unknownCommits: readonly string[];
  readonly marked: boolean;
  readonly markedCount: number;
  readonly markedPointIds: readonly string[];
};

export function formatStaleReport(report: StaleCommandReport): string {
  const lines = [
    `Stale check for ${report.projectSlug} (${report.repoRoot})`,
    `Stale points: ${String(report.stalePoints.length)}${report.marked ? ` (marked ${String(report.markedCount)} stale)` : ""}`,
  ];
  for (const point of report.stalePoints) {
    lines.push(
      `  - ${point.id} ${point.submoduleSlug}/${point.lane} ${point.title} (${point.filePath}, verified@${point.verifiedCommit ?? "?"})`,
    );
  }
  if (report.unknownCommits.length > 0) {
    lines.push(
      `Unreachable/unknown commits (${String(report.unknownCommits.length)}): ${report.unknownCommits.join(", ")}`,
    );
  }
  return lines.join("\n");
}

export function formatDeleted(label: string, result: DeleteResult): string {
  return `Deleted ${label} ${result.id}`;
}
