/**
 * Pipeline message prefix for the nightly extended test tier run on main.
 * Deliberately not `ci-maintenance/`: maintenance admission treats a main
 * pipeline carrying that prefix as busy, and the nightly is not maintenance.
 */
export const CI_EXTENDED_VERIFY_PREFIX = "ci-extended-verify/";
/** The extended test tier workflow the config extension emits for an accepted request. */
export const CI_EXTENDED_VERIFY_WORKFLOW = "verify-extended";
/** The nightly Paper smoke: the request's second workflow, off pull requests. */
export const CI_EXTENDED_PAPER_SMOKE_WORKFLOW = "paper-smoke-nightly";
/** The nightly full unit coverage workflow. */
export const CI_EXTENDED_COVERAGE_WORKFLOW = "verify-coverage-nightly";
/** The nightly Vitest browser-mode coverage workflow. */
export const CI_EXTENDED_BROWSER_COVERAGE_WORKFLOW =
  "verify-browser-coverage-nightly";
/** The nightly Scout design audit: runs in the browser image, off pull requests. */
export const CI_EXTENDED_DESIGN_AUDIT_WORKFLOW = "scout-design-audit-nightly";
/**
 * Who a red night's Tracker issue is assigned to: the key of an actor Tracker
 * already knows (`human:jerred`, say), because Tracker refuses an unknown one.
 * Null leaves the issue unassigned. It applies to issues opened from then on.
 */
export const NIGHTLY_RED_OWNER: string | null = null;
/**
 * Workflows an accepted request must list, and pass, to be green. Any other
 * workflow in the pipeline, such as the three browser suites, must also pass
 * but is not missed when absent: adding a name here changes how a recorded
 * green night replays.
 */
export const CI_EXTENDED_REQUIRED_WORKFLOWS: readonly string[] = [
  CI_EXTENDED_VERIFY_WORKFLOW,
  CI_EXTENDED_PAPER_SMOKE_WORKFLOW,
  CI_EXTENDED_COVERAGE_WORKFLOW,
  CI_EXTENDED_BROWSER_COVERAGE_WORKFLOW,
  CI_EXTENDED_DESIGN_AUDIT_WORKFLOW,
];
/** Emitted instead when the requested source is no longer the verified main. */
export const CI_EXTENDED_SUPERSEDED_WORKFLOW = "extended-superseded";

export const ACTIVE_PIPELINE_STATUSES: ReadonlySet<string> = new Set([
  "created",
  "pending",
  "running",
  "blocked",
]);

export type ExtendedVerifyRequest = {
  requestId: string;
  /** The newest verified main commit the run was selected for. */
  source: string;
};

export type ExtendedVerifyReceipt = {
  number: number;
  url: string;
  /** The commit Woodpecker recorded: the branch tip at submission. */
  commit: string;
  status: string;
  workflows: { name: string; state: string }[];
};

export type ExtendedVerifySubmission =
  | { kind: "submitted"; receipt: ExtendedVerifyReceipt }
  | { kind: "deferred"; reason: string }
  | { kind: "skipped"; reason: "disabled" };

export type CiExtendedVerifySkipReason =
  | "disabled"
  | "no-verified-source"
  | "deferred"
  | "superseded";

/**
 * The Workflow's input. The schedule passes none. `reportPipeline` skips
 * submission and runs only the terminal decision and the Tracker report for
 * an existing nightly pipeline, so the report path can be proven, or a report
 * lost while Tracker writes were paused re-posted, without waiting for a night.
 */
export type CiExtendedVerifyInput = { reportPipeline?: number };

/**
 * How a night ended. `starved` means no required workflow reported a test
 * verdict: the run hit the Workflow's own deadline, or every unfinished
 * workflow was killed before turbo printed a summary (a long CI queue wait).
 */
export type ExtendedVerifyVerdict = "green" | "red" | "starved";

export type CiExtendedVerifyResult =
  | {
      outcome: "verified";
      pipeline: number;
      url: string;
      commit: string;
      durationMs: number;
    }
  | { outcome: "skipped"; reason: CiExtendedVerifySkipReason; detail: string }
  | {
      /** A `reportPipeline` run: the verdict is reported, never thrown. */
      outcome: "reported";
      pipeline: number;
      url: string;
      verdict: ExtendedVerifyVerdict;
      report: ExtendedVerifyReportOutcome;
    };

/** One workflow that did not succeed, as its main step's log shows it. */
export type ExtendedVerifyWorkflowFinding = {
  name: string;
  state: string;
  /** Tasks on turbo's ` Failed:` summary line; empty without one. */
  failedTasks: string[];
  /** turbo's task total, when it printed a summary. */
  totalTasks: number | null;
  /** False when the workflow ended (or never ran) without a turbo verdict. */
  finished: boolean;
  detail: string;
  /** The failing step's last output, when turbo named no failed task. */
  lastLines?: string[];
};

export type ExtendedVerifyNightRef = {
  pipeline: number;
  url: string;
  source: string;
  /** UTC date of the pipeline's creation, `YYYY-MM-DD`. */
  night: string;
  status: string;
};

export type ExtendedVerifyCommitRange = {
  base: string;
  head: string;
  total: number;
  /** Newest first, capped; each squash subject carries its pull request. */
  commits: { sha: string; subject: string }[];
  compareUrl: string;
};

export type ExtendedVerifyEvidence = {
  night: ExtendedVerifyNightRef;
  /** Workflows that did not succeed; empty on a green night. */
  findings: ExtendedVerifyWorkflowFinding[];
  lastGreen: ExtendedVerifyNightRef | null;
  previousNight: ExtendedVerifyNightRef | null;
  sinceLastGreen: ExtendedVerifyCommitRange | null;
  sincePreviousNight: ExtendedVerifyCommitRange | null;
};

/** What the Workflow asks the Tracker report activity to record. */
export type ExtendedVerifyNightReport = {
  verdict: ExtendedVerifyVerdict;
  /** Set when the Workflow's own deadline ended observation. */
  deadline: { hours: number; status: string } | null;
  evidence: ExtendedVerifyEvidence;
};

export type ExtendedVerifyReportOutcome =
  | { action: "created"; issue: string }
  | { action: "commented"; issue: string }
  | { action: "closed"; issue: string }
  | { action: "already-reported"; issue: string }
  | { action: "none"; detail: string }
  | { action: "paused"; detail: string }
  | { action: "failed"; detail: string };

/** The durable `ciExtendedVerify` memo a describe call exposes. */
export type CiExtendedVerifyMemo = {
  requestId: string;
  source: string | null;
  pipeline: number | null;
  url: string | null;
  status: string | null;
  observation: string;
  /** Set at the terminal decision; `starved` nights are countable apart from red ones. */
  outcome?: ExtendedVerifyVerdict | "skipped";
  report?: ExtendedVerifyReportOutcome;
};

export function extendedVerifyMessage(requestId: string): string {
  return `${CI_EXTENDED_VERIFY_PREFIX}${requestId}`;
}

export function isTerminalPipelineStatus(status: string): boolean {
  return !ACTIVE_PIPELINE_STATUSES.has(status);
}

/**
 * The extension emits a superseded no-work step in place of the verification
 * workflow when main's verified head moved between selection and dispatch.
 */
export function supersededReceipt(receipt: ExtendedVerifyReceipt): boolean {
  const names = new Set(receipt.workflows.map((workflow) => workflow.name));
  return (
    names.has(CI_EXTENDED_SUPERSEDED_WORKFLOW) &&
    !names.has(CI_EXTENDED_VERIFY_WORKFLOW)
  );
}

/** Required workflows the receipt does not list at all. */
function missingWorkflows(receipt: ExtendedVerifyReceipt): string[] {
  const names = new Set(receipt.workflows.map((workflow) => workflow.name));
  return CI_EXTENDED_REQUIRED_WORKFLOWS.filter((name) => !names.has(name));
}

/**
 * A green receipt ran every required nightly workflow (extended verification,
 * Paper smoke, unit/browser coverage, and Scout design audit) to success; a
 * skipped or missing one is not green.
 */
export function extendedVerifySucceeded(receipt: ExtendedVerifyReceipt) {
  return (
    receipt.status === "success" &&
    missingWorkflows(receipt).length === 0 &&
    receipt.workflows.every((workflow) => workflow.state === "success")
  );
}

/** The failure text the Temporal failure watch forwards to Discord. */
export function extendedVerifyFailureMessage(
  receipt: ExtendedVerifyReceipt,
  source?: string | null,
): string {
  const failed = receipt.workflows
    .filter((workflow) => workflow.state !== "success")
    .map((workflow) => `${workflow.name}=${workflow.state}`);
  const missing = missingWorkflows(receipt).map(
    (name) => `no ${name} workflow ran`,
  );
  const problems = [...failed, ...missing];
  const detail =
    problems.length === 0
      ? "no workflow reported failure"
      : problems.join(", ");
  const commit = (source ?? receipt.commit).slice(0, 12);
  return `Extended verify pipeline ${receipt.number.toString()} ended ${receipt.status} at ${commit} (${detail}): ${receipt.url}`;
}

/**
 * A night with no test verdict at all was starved of CI capacity, not red:
 * the Workflow's deadline ended it, or every unfinished workflow was killed
 * (Woodpecker's own timeout) before turbo printed a summary.
 */
export function classifyRedNight(
  findings: readonly ExtendedVerifyWorkflowFinding[],
  deadlineHit: boolean,
): Exclude<ExtendedVerifyVerdict, "green"> {
  if (deadlineHit) return "starved";
  return findings.length > 0 && findings.every((finding) => !finding.finished)
    ? "starved"
    : "red";
}

/** The failure text for a pipeline still not terminal at the Workflow's deadline. */
export function extendedVerifyDeadlineMessage(
  receipt: ExtendedVerifyReceipt,
  hours: number,
): string {
  return `Extended verify pipeline ${receipt.number.toString()} did not finish within ${hours.toString()} hours of submission (status ${receipt.status}): ${receipt.url}`;
}
