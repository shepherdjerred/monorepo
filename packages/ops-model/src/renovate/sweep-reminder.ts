import type { RenovateActivityReportInput } from "./critical-cve-alert.ts";
import {
  DEPENDENCY_HOLDS,
  findDependencyHold,
  isInapplicableAdvisory,
  type DependencyHold,
} from "./dependency-holds.ts";
import { publicExposureForCandidate } from "./exposure.ts";
import {
  renovateTargetFromVersion,
  renovateTargetToVersion,
  type RankedRenovateUpdate,
  type RenovateRankingSnapshot,
} from "./ranking.ts";

export const SWEEP_REMINDER_REPORT_TYPE = "renovate-sweep-reminder";
export const SWEEP_REMINDER_SCHEDULE_ID = "renovate-sweep-reminder-weekly";
const HUB_RENOVATE_URL = "https://hub.tailnet-1a49.ts.net/renovate";

const CLUSTER_UPGRADE_PACKAGES = new Set([
  "siderolabs/talos",
  "siderolabs/kubelet",
  "siderolabs/installer-liskov",
  "siderolabs/installer-torvalds",
  "ghcr.io/siderolabs/installer",
  "kubernetes/kubernetes",
]);

function isClusterCandidate(candidate: RankedRenovateUpdate): boolean {
  return candidate.targets.some(
    (target) =>
      CLUSTER_UPGRADE_PACKAGES.has(target.packageName) ||
      (target.lookupName !== undefined &&
        CLUSTER_UPGRADE_PACKAGES.has(target.lookupName)),
  );
}

function isHeldCandidate(
  candidate: RankedRenovateUpdate,
  holds: readonly DependencyHold[],
): boolean {
  return candidate.targets.some(
    (target) =>
      findDependencyHold(target.packageName, holds) !== undefined ||
      (target.lookupName !== undefined &&
        findDependencyHold(target.lookupName, holds) !== undefined),
  );
}

function applicableSecurityIds(
  candidate: RankedRenovateUpdate,
  holds: readonly DependencyHold[],
): string[] {
  const advisory = candidate.securityAdvisory;
  if (advisory === undefined) return [];
  const names = [
    ...new Set(
      candidate.targets.flatMap((target) =>
        [target.packageName, target.lookupName ?? ""].filter(Boolean),
      ),
    ),
  ];
  return advisory.ids.filter(
    (id) => !names.some((pkg) => isInapplicableAdvisory(pkg, id, holds)),
  );
}

function formatCandidateLine(candidate: RankedRenovateUpdate): string {
  const first = candidate.targets[0];
  if (first === undefined) return candidate.name;
  const from = renovateTargetFromVersion(first) ?? "?";
  const to = renovateTargetToVersion(first);
  return `${candidate.name} (${from} -> ${to}, effort: ${candidate.effort})`;
}

type CategorizedBacklog = {
  readonly security: readonly RankedRenovateUpdate[];
  readonly cluster: readonly RankedRenovateUpdate[];
  readonly eligibleRoutine: readonly RankedRenovateUpdate[];
};

function categorizeBacklog(
  snapshot: RenovateRankingSnapshot,
  holds: readonly DependencyHold[],
): CategorizedBacklog {
  const security: RankedRenovateUpdate[] = [];
  const cluster: RankedRenovateUpdate[] = [];
  const eligibleRoutine: RankedRenovateUpdate[] = [];

  for (const candidate of snapshot.candidates) {
    if (isClusterCandidate(candidate)) {
      cluster.push(candidate);
      continue;
    }
    const secIds = applicableSecurityIds(candidate, holds);
    if (secIds.length > 0) {
      security.push(candidate);
      continue;
    }
    if (isHeldCandidate(candidate, holds)) {
      continue;
    }
    if (candidate.bake.state === "ready" && candidate.needed) {
      eligibleRoutine.push(candidate);
    }
  }
  return { security, cluster, eligibleRoutine };
}

function buildFindings(
  backlog: CategorizedBacklog,
  holds: readonly DependencyHold[],
): RenovateActivityReportInput["findings"] {
  const findings: RenovateActivityReportInput["findings"] = [];

  for (const candidate of backlog.security.slice(0, 15)) {
    const exposure = publicExposureForCandidate(candidate);
    const advisory = candidate.securityAdvisory;
    const ids = applicableSecurityIds(candidate, holds);
    const exposureText =
      exposure.length > 0
        ? `Public exposure: ${exposure.join(", ")}.`
        : "Internal exposure.";
    findings.push({
      id: `sec-${candidate.id.slice(0, 16)}`,
      state: "active",
      section: "Security updates (<30d accelerated)",
      condition: "security-update",
      severity: advisory?.maxSeverity === "CRITICAL" ? "critical" : "warning",
      summary: formatCandidateLine(candidate),
      detail: `Severity: ${advisory?.maxSeverity ?? "HIGH"} (${advisory?.source ?? "osv"}). Advisories: ${ids.join(", ")}. ${exposureText}`,
      evidenceReceiptIds: ["renovate-ranking-snapshot"],
    });
  }

  for (const candidate of backlog.cluster.slice(0, 10)) {
    findings.push({
      id: `cluster-${candidate.id.slice(0, 16)}`,
      state: "active",
      section: "Talos & Kubernetes updates",
      condition: "cluster-update",
      severity: "info",
      summary: formatCandidateLine(candidate),
      detail:
        "Requires live cluster upgrade (liskov -> torvalds -> upgrade-k8s -> kubelet) during a 0-player minecraft-tsmc-0 window.",
      evidenceReceiptIds: ["renovate-ranking-snapshot"],
    });
  }

  for (const candidate of backlog.eligibleRoutine.slice(0, 20)) {
    findings.push({
      id: `routine-${candidate.id.slice(0, 16)}`,
      state: "active",
      section: "Eligible routine updates (>=30d)",
      condition: "routine-update",
      severity: "info",
      summary: formatCandidateLine(candidate),
      detail: candidate.rationale,
      evidenceReceiptIds: ["renovate-ranking-snapshot"],
    });
  }

  for (const hold of holds) {
    const tracker =
      hold.trackerIssue === undefined ? "" : ` (${hold.trackerIssue})`;
    findings.push({
      id: `hold-${hold.packageName.replaceAll(/[^a-z0-9]+/giu, "-").toLowerCase()}`,
      state: "observing",
      section: "Intentional holds to re-evaluate",
      condition: "dependency-hold",
      severity: "info",
      summary: `${hold.packageName} held at ${hold.heldAt}${tracker}`,
      detail: `${hold.reason} Re-evaluate when: ${hold.reevaluateWhen} (last reviewed ${hold.lastReviewedAt}).`,
      evidenceReceiptIds: ["dependency-holds"],
    });
  }

  return findings;
}

export function buildRenovateSweepReminderReport(input: {
  readonly snapshot: RenovateRankingSnapshot | undefined;
  readonly startedAt: string;
  readonly holds?: readonly DependencyHold[];
}): RenovateActivityReportInput {
  const holds = input.holds ?? DEPENDENCY_HOLDS;
  const { snapshot, startedAt } = input;

  if (snapshot === undefined) {
    return {
      reportType: SWEEP_REMINDER_REPORT_TYPE,
      title: "Weekly Renovate Sweep Reminder: Ranking Snapshot Unavailable",
      scheduleId: SWEEP_REMINDER_SCHEDULE_ID,
      startedAt,
      execution: "partial",
      verdict: "inconclusive",
      headline:
        "No Renovate ranking snapshot was found in SeaweedFS; check renovate-ranking-daily before sweeping.",
      checks: [
        {
          id: "ranking-snapshot-present",
          label: "Latest Renovate ranking snapshot",
          required: true,
          status: "failed",
          summary: "renovate-ranking/v1/latest.json is missing.",
          evidenceReceiptIds: ["dependency-holds"],
        },
      ],
      evidence: [
        {
          id: "dependency-holds",
          source: "ops-model/dependency-holds",
          origin: "declared-collector",
          observedAt: startedAt,
          status: "success",
          excerpt: `${String(holds.length)} intentional dependency hold(s) loaded.`,
        },
      ],
      findings: [],
      limitations: [
        "Renovate ranking snapshot was missing from SeaweedFS at reminder time.",
      ],
      actions: [
        "Check renovate-ranking-daily in Temporal UI and run a fresh sweep via herdr dispatch using the dependency-sweep skill.",
      ],
      provenance: { source: "renovate-ranking/v1/latest.json" },
    };
  }

  const backlog = categorizeBacklog(snapshot, holds);
  const actionableCount =
    backlog.security.length +
    backlog.eligibleRoutine.length +
    backlog.cluster.length;
  const allClear = actionableCount === 0;
  const completeCoverage = snapshot.coverage === "complete";
  const confirmedAllClear = allClear && completeCoverage;

  let verdict: RenovateActivityReportInput["verdict"];
  let title: string;
  let headline: string;
  let actions: string[];

  if (confirmedAllClear) {
    verdict = "clear";
    title = "Weekly Renovate Sweep: All Clear (0 updates pending)";
    headline = `All clear — 0 security or >=30d dependency updates pending (${String(holds.length)} intentional hold(s) tracked).`;
    actions = [
      `Review Hub Renovate queue if desired: ${HUB_RENOVATE_URL}`,
      "No sweep needed this week unless you want to re-evaluate an intentional hold.",
    ];
  } else if (allClear) {
    verdict = "inconclusive";
    title = "Weekly Renovate Sweep: Inconclusive (partial scan coverage)";
    headline = `No actionable updates surfaced, but the latest Renovate scan had partial coverage (${String(snapshot.warnings.length)} warning(s)); verify before skipping this week's sweep.`;
    actions = [
      `Inspect partial-coverage warnings in Hub Renovate queue: ${HUB_RENOVATE_URL}`,
      "Check renovate-ranking-daily in Temporal UI before assuming 0 updates are pending.",
    ];
  } else {
    verdict = "attention";
    title = `Weekly Renovate Sweep: ${String(backlog.security.length)} security, ${String(backlog.eligibleRoutine.length)} routine (>=30d), ${String(backlog.cluster.length)} cluster`;
    headline = `${String(actionableCount)} actionable update(s) ready for your weekly sweep (${String(backlog.security.length)} security, ${String(backlog.eligibleRoutine.length)} routine >=30d, ${String(backlog.cluster.length)} cluster).`;
    actions = [
      `Start a weekly sweep via herdr dispatch: "Load the dependency-sweep skill and run this week's Renovate dependency & security sweep."`,
      `Review full ranked queue and Trivy CVE diffs in Hub: ${HUB_RENOVATE_URL}`,
    ];
  }

  return {
    reportType: SWEEP_REMINDER_REPORT_TYPE,
    title,
    scheduleId: SWEEP_REMINDER_SCHEDULE_ID,
    startedAt,
    execution: completeCoverage ? "complete" : "partial",
    verdict,
    headline,
    checks: [
      {
        id: "renovate-backlog-summary",
        label: "Weekly Renovate sweep backlog",
        required: true,
        status: confirmedAllClear ? "passed" : "failed",
        summary: headline,
        evidenceReceiptIds: ["renovate-ranking-snapshot"],
      },
    ],
    evidence: [
      {
        id: "renovate-ranking-snapshot",
        source: "renovate-ranking-daily",
        origin: "declared-collector",
        observedAt: snapshot.scannedAt,
        status: "success",
        url: HUB_RENOVATE_URL,
        excerpt: `Scanned at ${snapshot.scannedAt} on ${snapshot.baseSha.slice(0, 12)} (${snapshot.coverage}): ${String(snapshot.candidates.length)} total candidates.`,
      },
      {
        id: "dependency-holds",
        source: "ops-model/dependency-holds",
        origin: "declared-collector",
        observedAt: startedAt,
        status: "success",
        excerpt: `${String(holds.length)} intentional hold(s) tracked in packages/ops-model/src/renovate/dependency-holds.json.`,
      },
    ],
    findings: buildFindings(backlog, holds),
    limitations: snapshot.warnings.slice(0, 5),
    actions,
    provenance: {
      repoSha: snapshot.baseSha,
      source: "renovate-ranking/v1/latest.json",
    },
  };
}
