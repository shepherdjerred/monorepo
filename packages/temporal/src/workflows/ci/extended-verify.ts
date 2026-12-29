import {
  ActivityFailure,
  ApplicationFailure,
  patched,
  proxyActivities,
  sleep,
  upsertMemo,
  uuid4,
} from "@temporalio/workflow";
import type { CiExtendedVerifyActivities } from "#activities/maintenance/ci-extended-verify/ci-extended-verify.ts";
import type { CiExtendedVerifyEvidenceActivities } from "#activities/maintenance/ci-extended-verify/evidence.ts";
import type { CiExtendedVerifyReportActivities } from "#activities/maintenance/ci-extended-verify/report.ts";
import {
  classifyRedNight,
  extendedVerifyDeadlineMessage,
  extendedVerifyFailureMessage,
  extendedVerifySucceeded,
  isTerminalPipelineStatus,
  supersededReceipt,
  type CiExtendedVerifyInput,
  type CiExtendedVerifyMemo,
  type CiExtendedVerifyResult,
  type CiExtendedVerifySkipReason,
  type ExtendedVerifyNightReport,
  type ExtendedVerifyReceipt,
  type ExtendedVerifyReportOutcome,
  type ExtendedVerifyRequest,
  type ExtendedVerifySubmission,
  type ExtendedVerifyVerdict,
} from "#shared/ci-extended-verify.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

/**
 * Runs that record this marker own their deadline and report each finished
 * night to Tracker. Histories recorded before it replay the old path.
 */
export const CI_EXTENDED_VERIFY_OWNER_PATCH = "ci-extended-verify-owner-v1";

const reads = proxyActivities<CiExtendedVerifyActivities>({
  taskQueue: TASK_QUEUES.REPO_AUTOMATION,
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 3, initialInterval: "10 seconds" },
});
// Polling outlives a Woodpecker restart: a transient API outage during a
// multi-hour run must not become a false nightly failure.
const polls = proxyActivities<CiExtendedVerifyActivities>({
  taskQueue: TASK_QUEUES.REPO_AUTOMATION,
  startToCloseTimeout: "1 minute",
  retry: {
    maximumAttempts: 5,
    initialInterval: "30 seconds",
    backoffCoefficient: 2,
    maximumInterval: "5 minutes",
  },
});
const writes = proxyActivities<CiExtendedVerifyActivities>({
  taskQueue: TASK_QUEUES.REPO_AUTOMATION,
  startToCloseTimeout: "1 minute",
  // A lost POST response never authorizes another submission.
  retry: { maximumAttempts: 1 },
});
// Two step logs of a few MB each, plus history pages and GitHub compares.
const evidence = proxyActivities<CiExtendedVerifyEvidenceActivities>({
  taskQueue: TASK_QUEUES.REPO_AUTOMATION,
  startToCloseTimeout: "5 minutes",
  heartbeatTimeout: "2 minutes",
  retry: { maximumAttempts: 3, initialInterval: "30 seconds" },
});
// Only infra workers reach Tracker. Every write carries the pipeline's
// marker, so a retry after a lost response writes nothing twice.
const tracker = proxyActivities<CiExtendedVerifyReportActivities>({
  taskQueue: TASK_QUEUES.INFRA,
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 3, initialInterval: "30 seconds" },
});

/** A canary rarely runs longer than an hour; after that the night is skipped. */
const DEFERRAL_LIMIT = 6;
const DEFERRAL_DELAY = "10 minutes";
const POLL_INTERVAL = "2 minutes";
const READ_BACK_DELAY = "1 minute";
/**
 * Woodpecker ends the pipeline 270 minutes after its workflows start, and that
 * includes the CI queue wait. Five hours from submission adds room for agent
 * pickup; a pipeline still running then was starved of capacity.
 */
const DEADLINE_HOURS = 5;
const DEADLINE_MS = DEADLINE_HOURS * 60 * 60 * 1000;
const FAILURE_TYPES: Record<ExtendedVerifyVerdict, string> = {
  green: "CiExtendedVerifyGreen",
  red: "CiExtendedVerifyRed",
  starved: "CiExtendedVerifyStarved",
};

/** The activity's own message, not the SDK's `Activity task failed` wrapper. */
function failureReason(error: unknown): string {
  if (error instanceof ActivityFailure && error.cause instanceof Error)
    return error.cause.message;
  return error instanceof Error ? error.message : String(error);
}

/** Submits once; an ambiguous write is reconciled by request ID, never repeated. */
async function submit(
  request: ExtendedVerifyRequest,
  record: (observation: string) => void,
): Promise<ExtendedVerifySubmission> {
  try {
    return await writes.submitExtendedVerify(request);
  } catch (error) {
    record(
      `Submission outcome uncertain (${failureReason(error)}); reading back by request ID`,
    );
    await sleep(READ_BACK_DELAY);
    const receipt = await reads.findExtendedVerifyReceipt(request.requestId);
    if (receipt !== null) return { kind: "submitted", receipt };
    const message = `Extended verify submission ${request.requestId} failed and left no pipeline receipt: ${failureReason(error)}`;
    record(message);
    throw ApplicationFailure.nonRetryable(message);
  }
}

/** Evidence, then the Tracker report. Reporting never changes the verdict. */
async function reportNight(
  receipt: ExtendedVerifyReceipt,
  green: boolean,
  deadlineHit: boolean,
): Promise<{
  verdict: ExtendedVerifyVerdict;
  report: ExtendedVerifyReportOutcome;
}> {
  let verdict: ExtendedVerifyVerdict = green
    ? "green"
    : deadlineHit
      ? "starved"
      : "red";
  try {
    const found = await evidence.collectExtendedVerifyEvidence({
      pipeline: receipt.number,
      green,
    });
    if (!green) verdict = classifyRedNight(found.findings, deadlineHit);
    const night: ExtendedVerifyNightReport = {
      verdict,
      deadline: deadlineHit
        ? { hours: DEADLINE_HOURS, status: receipt.status }
        : null,
      evidence: found,
    };
    return { verdict, report: await tracker.reportExtendedVerifyNight(night) };
  } catch (error) {
    return {
      verdict,
      report: { action: "failed", detail: failureReason(error) },
    };
  }
}

function describeReport(report: ExtendedVerifyReportOutcome): string {
  return "issue" in report
    ? `${report.action} ${report.issue}`
    : `${report.action}: ${report.detail}`;
}

/** One run's durable memo and the helpers that keep it current. */
function nightState(requestId: string, owned: boolean) {
  const memo: CiExtendedVerifyMemo = {
    requestId,
    source: null,
    pipeline: null,
    url: null,
    status: null,
    observation: "selecting the verified main source",
  };
  const record = (observation: string) => {
    memo.observation = observation;
    upsertMemo({ ciExtendedVerify: memo });
  };
  const skip = (
    reason: CiExtendedVerifySkipReason,
    detail: string,
  ): CiExtendedVerifyResult => {
    if (owned) memo.outcome = "skipped";
    record(`Skipped (${reason}): ${detail}`);
    return { outcome: "skipped", reason, detail };
  };
  return { owned, requestId, memo, record, skip };
}
type Night = ReturnType<typeof nightState>;

/** Selects and submits, deferring behind canaries, until there is a receipt or the night is skipped. */
async function submitNight(
  night: Night,
): Promise<ExtendedVerifyReceipt | CiExtendedVerifyResult> {
  const { memo, record, skip, requestId } = night;
  for (let deferrals = 0; ; deferrals++) {
    // Nothing has been written yet, so a source that moved while deferred is
    // simply reselected under the same request ID.
    memo.source = await reads.selectExtendedVerifySource();
    if (memo.source === null)
      return skip("no-verified-source", "no complete main build to verify");
    record(`Submitting request ${requestId} for ${memo.source}`);
    const submission = await submit({ requestId, source: memo.source }, record);
    if (submission.kind === "skipped")
      return skip("disabled", "ci-extended-verify-dispatch-enabled is off");
    if (submission.kind === "submitted") return submission.receipt;
    if (deferrals >= DEFERRAL_LIMIT)
      return skip(
        "deferred",
        `still deferred after ${DEFERRAL_LIMIT.toString()} attempts: ${submission.reason}`,
      );
    record(`Deferred: ${submission.reason}; retrying in ${DEFERRAL_DELAY}`);
    await sleep(DEFERRAL_DELAY);
  }
}

/** Polls until the pipeline ends or, on owned runs, until the deadline passes. */
async function observe(
  night: Night,
  submitted: ExtendedVerifyReceipt,
): Promise<{ receipt: ExtendedVerifyReceipt; deadlineHit: boolean }> {
  const { memo, record } = night;
  let receipt = submitted;
  memo.pipeline = receipt.number;
  memo.url = receipt.url;
  memo.status = receipt.status;
  record(`Pipeline ${receipt.number.toString()} is ${receipt.status}`);
  const deadline = Date.now() + DEADLINE_MS;
  while (!isTerminalPipelineStatus(receipt.status)) {
    if (night.owned && Date.now() >= deadline)
      return { receipt, deadlineHit: true };
    await sleep(POLL_INTERVAL);
    receipt = await polls.describeExtendedVerify(receipt.number);
    memo.status = receipt.status;
    record(`Pipeline ${receipt.number.toString()} is ${receipt.status}`);
  }
  return { receipt, deadlineHit: false };
}

/**
 * The terminal decision. Owned runs report the night first; a `reportPipeline`
 * run returns the verdict, and a nightly run fails on anything but green.
 */
async function conclude(
  night: Night,
  observed: { receipt: ExtendedVerifyReceipt; deadlineHit: boolean },
  options: { reportOnly: boolean; startedAt: number },
): Promise<CiExtendedVerifyResult> {
  const { memo, record, owned } = night;
  const { receipt, deadlineHit } = observed;
  if (supersededReceipt(receipt))
    return night.skip(
      "superseded",
      `main advanced before pipeline ${receipt.number.toString()} ran; ${receipt.url}`,
    );
  const green = !deadlineHit && extendedVerifySucceeded(receipt);
  const failure = deadlineHit
    ? extendedVerifyDeadlineMessage(receipt, DEADLINE_HOURS)
    : extendedVerifyFailureMessage(receipt, memo.source);
  let verdict: ExtendedVerifyVerdict = green ? "green" : "red";
  if (owned) {
    record(
      `${green ? `Pipeline ${receipt.number.toString()} is green` : failure}; reporting to Tracker`,
    );
    const reported = await reportNight(receipt, green, deadlineHit);
    verdict = reported.verdict;
    memo.outcome = verdict;
    memo.report = reported.report;
    if (options.reportOnly) {
      record(
        `Reported pipeline ${receipt.number.toString()} as ${verdict}: ${describeReport(reported.report)}`,
      );
      return {
        outcome: "reported",
        pipeline: receipt.number,
        url: receipt.url,
        verdict,
        report: reported.report,
      };
    }
  }
  if (!green) {
    record(
      memo.report === undefined
        ? failure
        : `${failure}; Tracker: ${describeReport(memo.report)}`,
    );
    // Typed only on owned runs, so starved nights count apart from red ones.
    const type = owned ? FAILURE_TYPES[verdict] : undefined;
    throw ApplicationFailure.nonRetryable(failure, type);
  }
  const durationMs = Date.now() - options.startedAt;
  record(
    `Pipeline ${receipt.number.toString()} verified ${memo.source ?? receipt.commit} in ${Math.round(durationMs / 60_000).toString()} min`,
  );
  return {
    outcome: "verified",
    pipeline: receipt.number,
    url: receipt.url,
    commit: memo.source ?? receipt.commit,
    durationMs,
  };
}

/**
 * Nightly extended test tier on the newest verified main.
 *
 * One manual Woodpecker pipeline carries `CI_EXTENDED_REQUEST` and
 * `CI_EXTENDED_SOURCE`; the config extension emits its required workflows.
 * The Workflow polls with durable timers for at most five hours after
 * submission, so a night starved of CI capacity ends as an explicit failure
 * before the schedule's execution timeout. A finished night is reported to
 * Tracker: one `nightly-extended-red` issue per red streak, commented on each
 * further red night and closed on the first green one. A red night still fails
 * the Workflow, and `temporal-failure-watch` still raises the Alertmanager
 * occurrence. A disabled flag, a missing verified source, an hour of deferral
 * behind a canary, or a superseded source ends the run as skipped, never
 * failed, and reports nothing.
 *
 * `reportPipeline` skips submission and reports an existing nightly pipeline;
 * that run returns its verdict instead of failing.
 */
export async function runCiExtendedVerifyWorkflow(
  input: CiExtendedVerifyInput = {},
): Promise<CiExtendedVerifyResult> {
  const owned = patched(CI_EXTENDED_VERIFY_OWNER_PATCH);
  const startedAt = Date.now();
  // Recorded before any write; replay never invents another ID.
  const night = nightState(uuid4(), owned);
  const reportOnly = owned && input.reportPipeline !== undefined;
  let submitted: ExtendedVerifyReceipt | CiExtendedVerifyResult;
  if (reportOnly && input.reportPipeline !== undefined) {
    night.record(
      `Reporting existing pipeline ${input.reportPipeline.toString()}`,
    );
    submitted = await reads.describeExtendedVerify(input.reportPipeline);
  } else {
    submitted = await submitNight(night);
  }
  if ("outcome" in submitted) return submitted;
  const observed = await observe(night, submitted);
  return await conclude(night, observed, { reportOnly, startedAt });
}
