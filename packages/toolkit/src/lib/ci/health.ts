import { workflowStatus } from "./status.ts";
import {
  effectivePrPipeline,
  evaluateReadiness,
  pipelineState,
  requiredChecks,
  requiresPrWoodpecker,
  type Snapshot,
  type Verdict,
} from "./readiness.ts";
import type { WoodpeckerPipeline } from "#lib/woodpecker/ci.ts";
import type { MergeCheckResult } from "#lib/git/conflicts.ts";
import type {
  GitHubCheck,
  HealthCheck,
  HealthReport,
  HealthStatus,
  PullRequest,
} from "#lib/github/types.ts";
import type { StaleBaseReport } from "./stale-base/evaluate.ts";
const MONOREPO_REPOSITORY = "shepherdjerred/monorepo";

export type ReviewEvidence = {
  readonly author: string;
  readonly state: string;
};

export type PrHealthEvidence = {
  readonly pr: PullRequest;
  readonly merge: MergeCheckResult;
  readonly githubChecks: readonly GitHubCheck[];
  readonly ciPipeline: WoodpeckerPipeline | null;
  readonly reviews: readonly ReviewEvidence[];
  readonly snapshot?: Snapshot;
  readonly staleBase?: StaleBaseReport | undefined;
};

/**
 * Map a Woodpecker pipeline status onto PR health.
 *
 * Throws on an unrecognised status rather than guessing. A status this does
 * not know about is a Woodpecker upgrade that changed the vocabulary, and
 * defaulting it either way would silently misreport whether a PR is safe to
 * merge.
 *
 * `skipped` and `blocked` are UNHEALTHY rather than pending: a pipeline that
 * was skipped never ran the gates, and one blocked on approval will not
 * proceed without a human.
 */
const statusForWoodpeckerPipeline = workflowStatus;

function statusForGitHubCheck(check: GitHubCheck): HealthStatus {
  switch (check.bucket.toLowerCase()) {
    case "pass":
    case "skipping":
      return "HEALTHY";
    case "fail":
    case "cancel":
      return "UNHEALTHY";
    case "pending":
      return "PENDING";
    default:
      throw new Error(
        `Unknown GitHub check bucket for ${check.name}: ${check.bucket}`,
      );
  }
}

/**
 * Is this GitHub check the one our own CI posts?
 *
 * Matched by host rather than only by name so a renamed status context does
 * not start being double-counted as an unrelated external check.
 */
function isOwnCiCheck(check: GitHubCheck): boolean {
  if (check.name.startsWith("ci/woodpecker")) {
    return true;
  }
  if (check.link === undefined || check.link.length === 0) {
    return false;
  }
  try {
    return new URL(check.link).hostname === "woodpecker.sjer.red";
  } catch {
    return false;
  }
}

function mergeHealth(result: MergeCheckResult, strict = false): HealthCheck {
  if (result.hasConflicts) {
    return {
      name: "Merge Conflicts",
      status: "UNHEALTHY",
      details: [
        `PR head ${result.headSha.slice(0, 12)} conflicts with current origin/${result.baseBranch}`,
        ...result.conflictingFiles.map((file) => `Conflicting file: ${file}`),
      ],
      commands: ["toolkit git-spice repo sync --restack=aboves"],
    };
  }
  if (!result.upToDate) {
    return {
      name: "Merge Conflicts",
      status: strict ? "PENDING" : "HEALTHY",
      details: [
        `No merge conflicts with current origin/${result.baseBranch}`,
        `PR head ${result.headSha.slice(0, 12)} is behind origin/${result.baseBranch}`,
      ],
      commands: ["toolkit git-spice repo sync --restack=aboves"],
    };
  }
  return {
    name: "Merge Conflicts",
    status: "HEALTHY",
    details: [
      `PR head ${result.headSha.slice(0, 12)} merges cleanly with current origin/${result.baseBranch}`,
      `Up to date with origin/${result.baseBranch}`,
    ],
  };
}

/**
 * Did this workflow fail in a way that blocks the PR?
 *
 * There is no soft-failure state to exclude any more. The advisory scanners
 * decide inside their own command whether findings are fatal and exit 0 when
 * they are not, so anything that reaches here as failed genuinely failed.
 */
function failedWorkflow(state: string): boolean {
  return ["failure", "error", "killed", "declined"].includes(
    state.toLowerCase(),
  );
}

function aggregateStatuses(statuses: readonly HealthStatus[]): HealthStatus {
  if (statuses.includes("UNHEALTHY")) {
    return "UNHEALTHY";
  }
  return statuses.includes("PENDING") ? "PENDING" : "HEALTHY";
}

function pipelineHealth(headSha: string, pipeline: WoodpeckerPipeline | null) {
  const details: string[] = [];
  const commands: string[] = [];
  let ciStatus: HealthStatus = "PENDING";

  if (pipeline === null) {
    details.push(
      `No Woodpecker pipeline found for exact PR head ${headSha.slice(0, 12)}`,
    );
    commands.push(`toolkit woodpecker pipeline ls ${MONOREPO_REPOSITORY}`);
  } else {
    ciStatus = statusForWoodpeckerPipeline(pipeline.status);
    details.push(
      `Woodpecker pipeline #${String(pipeline.number)} for exact head ${headSha.slice(0, 12)}: ${pipeline.status.toUpperCase()}`,
    );
    commands.push(
      `toolkit woodpecker pipeline show ${MONOREPO_REPOSITORY} ${String(pipeline.number)}`,
    );

    const failures = pipeline.workflows.filter((workflow) =>
      failedWorkflow(workflow.state),
    );
    if (failures.length > 0) {
      ciStatus = "UNHEALTHY";
    }
    for (const workflow of failures) {
      details.push(
        `Workflow "${workflow.name}" - ${workflow.state.toUpperCase()}`,
      );
    }
    if (failures.length > 0) {
      // One command for the whole pipeline rather than one per workflow: the
      // CLI's log command is addressed by step id, and a workflow name is not
      // one. The failing workflows are named in the details above.
      commands.push(
        `toolkit woodpecker pipeline log show ${MONOREPO_REPOSITORY} ${String(pipeline.number)}`,
      );
    }
  }

  return { ciStatus, details, commands };
}

export function ciHealth(
  headSha: string,
  githubChecks: readonly GitHubCheck[],
  pipeline: WoodpeckerPipeline | null,
): HealthCheck {
  const { ciStatus, details, commands } = pipelineHealth(headSha, pipeline);
  const ownCiChecks = githubChecks.filter((check) => isOwnCiCheck(check));
  // `ci/merge-conflict` has its own Merge Conflicts card; `ci/code-review`
  // stays here so Temporal's pending or failing review status surfaces in CI Status.
  const externalChecks = githubChecks.filter(
    (check) => !isOwnCiCheck(check) && check.name !== "ci/merge-conflict",
  );
  const externalStatuses = new Set(
    externalChecks.map((check) => statusForGitHubCheck(check)),
  );
  for (const check of externalChecks) {
    const status = statusForGitHubCheck(check);
    if (status !== "HEALTHY") {
      details.push(`GitHub check "${check.name}" - ${check.state}`);
    }
  }

  if (pipeline !== null && ownCiChecks.length > 0) {
    const githubReportedStatus = aggregateStatuses(
      ownCiChecks.map((check) => statusForGitHubCheck(check)),
    );
    if (githubReportedStatus !== ciStatus) {
      details.push(
        `GitHub's check metadata disagrees with authoritative pipeline #${String(pipeline.number)}; trusting Woodpecker`,
      );
    }
  }

  let status = ciStatus;
  if (externalStatuses.has("UNHEALTHY")) {
    status = "UNHEALTHY";
  } else if (status !== "UNHEALTHY" && externalStatuses.has("PENDING")) {
    status = "PENDING";
  }

  return { name: "CI Status", status, details, commands };
}

function approvalHealth(
  reviewDecision: PullRequest["reviewDecision"],
  reviews: readonly ReviewEvidence[],
): HealthCheck {
  const details = reviews.map((review) => `${review.author}: ${review.state}`);
  if (reviewDecision === "APPROVED" || reviewDecision === null) {
    return { name: "Approval", status: "HEALTHY", details };
  }
  if (reviewDecision === "CHANGES_REQUESTED") {
    return { name: "Approval", status: "UNHEALTHY", details };
  }
  return {
    name: "Approval",
    status: "PENDING",
    details:
      details.length === 0 ? ["Required review is outstanding"] : details,
  };
}

export function buildPrHealthReport(evidence: PrHealthEvidence): HealthReport {
  const checks = [
    mergeHealth(evidence.merge, evidence.snapshot?.rules.strict ?? false),
    evidenceCiHealth(evidence),
    approvalHealth(evidence.pr.reviewDecision, evidence.reviews),
  ];
  const verdict =
    evidence.snapshot === undefined
      ? null
      : evaluateReadiness(evidence.snapshot, evidence.pr.headRefOid);
  if (verdict !== null)
    checks.push({
      name: "Merge Readiness",
      status: readinessHealth(verdict.outcome),
      details: verdict.reasons,
      commands: verdict.commands,
    });
  return {
    prNumber: evidence.pr.number,
    prUrl: evidence.pr.url,
    overallStatus: aggregateStatuses(checks.map((check) => check.status)),
    checks,
    nextSteps:
      verdict === null
        ? nextStepsFor(checks)
        : readinessSteps(verdict, evidence.snapshot?.main.state === "red"),
    ...(evidence.staleBase === undefined
      ? {}
      : { staleBase: evidence.staleBase }),
  };
}

const RED_MAIN_STEP =
  "Main is red; keep working. Read active threads with toolkit forum list --json; follow an owned recovery, repair main if your changes caused the failure, or claim/post a notice (--owner me) to fix an unowned blocker when no better owner is working on it. Otherwise continue your task.";

function readinessSteps(verdict: Verdict, mainRed: boolean): string[] {
  if (verdict.outcome === "ready") return [];
  // A red main no longer decides a pending PR's verdict, but a one-shot
  // report still surfaces it.
  const steps = [...verdict.reasons, ...verdict.commands];
  return mainRed && verdict.outcome !== "main_red"
    ? [...steps, RED_MAIN_STEP]
    : steps;
}

function evidenceCiHealth(evidence: PrHealthEvidence): HealthCheck {
  const report = ciHealth(
    evidence.pr.headRefOid,
    evidence.githubChecks,
    evidence.ciPipeline,
  );
  if (evidence.snapshot === undefined) return report;
  const effectivePipeline = effectivePrPipeline(evidence.snapshot);
  const trainFirstNoPipeline =
    !requiresPrWoodpecker(evidence.snapshot) && effectivePipeline === null;
  const states = [
    ...(trainFirstNoPipeline ? [] : [pipelineState(effectivePipeline)]),
    ...requiredChecks(evidence.snapshot).map((check) => check.state),
  ];
  const statuses = states.map((state): HealthStatus => {
    if (state === "pass") return "HEALTHY";
    return state === "pending" ? "PENDING" : "UNHEALTHY";
  });
  if (!trainFirstNoPipeline) {
    return { ...report, status: aggregateStatuses(statuses) };
  }
  return {
    ...report,
    status: aggregateStatuses(statuses),
    details: [
      "No standalone PR Woodpecker pipeline required; full CI runs in Merge Train.",
      ...report.details.filter(
        (line) => !line.startsWith("No Woodpecker pipeline found"),
      ),
    ],
    commands: [],
  };
}

function readinessHealth(outcome: string): HealthStatus {
  if (outcome === "ready") return "HEALTHY";
  return outcome === "waiting" ? "PENDING" : "UNHEALTHY";
}

function nextStepsFor(checks: HealthCheck[]): string[] {
  const nextSteps: string[] = [];
  const [merge, ci, approval] = checks;
  if (merge?.status === "UNHEALTHY") {
    nextSteps.push("Resolve merge conflicts and restack the branch");
  } else if (merge?.status === "PENDING") {
    nextSteps.push("Restack the branch on current origin/main");
  }
  if (ci?.status === "UNHEALTHY") {
    nextSteps.push(
      "Inspect the exact-head Woodpecker pipeline and fix hard failures",
    );
  } else if (ci?.status === "PENDING") {
    nextSteps.push("Wait for the exact-head Woodpecker pipeline to complete");
  }
  if (approval?.status === "UNHEALTHY") {
    nextSteps.push("Address review feedback");
  } else if (approval?.status === "PENDING") {
    nextSteps.push("Request review");
  }

  return nextSteps;
}
