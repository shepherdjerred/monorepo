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
/** Every workflow an accepted request must run, and pass, to be green. */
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

export type CiExtendedVerifyResult =
  | {
      outcome: "verified";
      pipeline: number;
      url: string;
      commit: string;
      durationMs: number;
    }
  | { outcome: "skipped"; reason: CiExtendedVerifySkipReason; detail: string };

/** The durable `ciExtendedVerify` memo a describe call exposes. */
export type CiExtendedVerifyMemo = {
  requestId: string;
  source: string | null;
  pipeline: number | null;
  url: string | null;
  status: string | null;
  observation: string;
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
