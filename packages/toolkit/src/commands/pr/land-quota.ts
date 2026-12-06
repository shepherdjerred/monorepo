import { RESUME_SPREAD_MS } from "#lib/ci/github/budget.ts";
import type { Verdict } from "#lib/ci/readiness.ts";
import { sleep } from "#lib/ci/wait/sleep.ts";
import type { WaitResult } from "#lib/ci/wait/wait.ts";
import { formatMergeStderr } from "./land-git-spice.ts";

const GIT_SPICE_TRANSPORT_ERROR =
  /connection reset by peer|ECONNRESET|ETIMEDOUT|TLS handshake timeout|unexpected EOF/iu;
export const MAX_MERGE_TRANSPORT_RETRIES = 2;

export type MergeResult =
  | number
  | { code: number; stderr?: string | undefined };

export type LandOutcome = { result: WaitResult; mergeCommitSha: string | null };

export type Attempt =
  | { done: LandOutcome }
  | { retryAt: number; kind: "budget" | "refused"; otherwise: LandOutcome }
  | {
      retryDelayMs: number;
      kind: "transport";
      attemptNumber: number;
      otherwise: LandOutcome;
    };

export type RetryState = {
  quotaRetried: boolean;
  transportRetries: number;
};

export type PauseForQuota = (
  resumeAt: number,
  signal: AbortSignal,
  deadline: number | null,
) => Promise<void>;

export function landed(result: WaitResult, verdict: Verdict): WaitResult {
  return { ...result, verdict };
}

export function normalizeMergeResult(outcome: MergeResult): {
  code: number;
  stderr: string;
} {
  return typeof outcome === "number"
    ? { code: outcome, stderr: "" }
    : { code: outcome.code, stderr: outcome.stderr ?? "" };
}

export function mergedOutcome(
  number: number,
  result: WaitResult,
  mergeCommitSha: string | null | undefined,
  exitCode = 0,
): LandOutcome {
  const postMergeWarning =
    exitCode === 0
      ? null
      : `git-spice branch merge exited ${String(exitCode)} during post-merge local trunk sync after GitHub merged PR #${String(number)}.`;
  if (postMergeWarning !== null) console.error(postMergeWarning);
  return {
    result: landed(result, {
      outcome: "merged",
      reasons: [
        `Merged PR #${String(number)} as ${mergeCommitSha ?? "an unknown commit"}.`,
        ...(postMergeWarning === null ? [] : [postMergeWarning]),
      ],
      commands:
        mergeCommitSha === undefined || mergeCommitSha === null
          ? []
          : [`toolkit ci wait --main --head ${mergeCommitSha}`],
    }),
    mergeCommitSha: mergeCommitSha ?? null,
  };
}

export function failedOutcome(
  number: number,
  result: WaitResult,
  code: number,
  stderr = "",
): LandOutcome {
  const detail = formatMergeStderr(stderr);
  return {
    result: landed(result, {
      outcome: "merge_failed",
      reasons: [
        `Toolkit reported PR #${String(number)} ready, but git-spice branch merge exited ${String(code)} and the PR is not merged. Its output is above on stderr.`,
        ...(detail === null ? [] : [detail]),
      ],
      commands: [
        `toolkit pr health ${String(number)}`,
        `toolkit pr land ${String(number)}`,
      ],
    }),
    mergeCommitSha: null,
  };
}

export function canRetryTransportFailure(options: {
  code: number;
  stderr: string;
  after: { merged: boolean; state: string; head: { sha: string } };
  expectedHeadSha: string;
  transportRetries: number;
}): boolean {
  const { code, stderr, after, expectedHeadSha, transportRetries } = options;
  return (
    code !== 0 &&
    !after.merged &&
    after.state === "open" &&
    after.head.sha === expectedHeadSha &&
    transportRetries < MAX_MERGE_TRANSPORT_RETRIES &&
    GIT_SPICE_TRANSPORT_ERROR.test(stderr)
  );
}

export async function pauseForQuota(
  resumeAt: number,
  signal: AbortSignal,
  deadline: number | null,
): Promise<void> {
  const spread = resumeAt + Math.floor(Math.random() * RESUME_SPREAD_MS);
  const at = deadline === null ? spread : Math.min(spread, deadline);
  console.error(
    `GitHub GraphQL budget cannot cover a merge; resuming at ${new Date(at).toISOString()} and re-checking readiness. This does not mean CI failed.`,
  );
  await sleep(Math.max(0, at - Date.now()), signal);
}

async function pauseWithin(
  retryAt: number,
  deadline: number | null,
  signal: AbortSignal,
  pause: PauseForQuota,
): Promise<boolean> {
  if (deadline === null) {
    await pause(retryAt, signal, null);
    return true;
  }
  if (retryAt > deadline) return false;
  await pause(retryAt, signal, deadline);
  return Date.now() < deadline;
}

export async function pauseBeforeRetry(
  context: {
    readonly number: number;
    readonly deadline: number | null;
    readonly signal: AbortSignal;
  },
  attempt: Exclude<Attempt, { done: LandOutcome }>,
  retryState: RetryState,
  pause: PauseForQuota,
): Promise<boolean> {
  const { number, deadline, signal } = context;
  if (attempt.kind === "transport") {
    retryState.transportRetries = attempt.attemptNumber;
    if (deadline !== null && Date.now() >= deadline) return false;
    console.error(
      `git-spice branch merge hit a transient GitHub transport error on PR #${String(number)} (retry ${String(attempt.attemptNumber)}/${String(MAX_MERGE_TRANSPORT_RETRIES)}); re-checking readiness before retrying.`,
    );
    const waitMs =
      deadline === null
        ? attempt.retryDelayMs
        : Math.max(0, Math.min(attempt.retryDelayMs, deadline - Date.now()));
    await sleep(waitMs, signal);
    return deadline === null || Date.now() < deadline;
  }
  if (attempt.kind === "refused") retryState.quotaRetried = true;
  return pauseWithin(attempt.retryAt, deadline, signal, pause);
}
