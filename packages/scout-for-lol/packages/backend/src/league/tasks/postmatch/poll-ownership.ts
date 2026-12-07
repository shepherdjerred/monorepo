import * as Sentry from "@sentry/bun";
import { createLogger } from "#src/logger.ts";
import { matchHistoryPollingSkipsTotal } from "#src/metrics/index.ts";
import {
  claimPostMatchPoll,
  type PostMatchPollOwner,
} from "#src/league/tasks/recovery/app-state.ts";

/**
 * Who may run a post-match poll, and for how long they hold it.
 *
 * Two guards live here because they answer the same question over different
 * spans. The in-process flag serializes the poll passes inside ONE worker and
 * lasts exactly as long as the call; the durable claim on `BotState` serializes
 * them across workers and lasts as long as the discovery Workflow that took it. Keeping them together is what stops a caller
 * taking one and believing it has the other.
 */

const logger = createLogger("postmatch-poll-ownership");

const POLLING_LOCK_TIMEOUT_MS = 5 * 60 * 1000;

type ActivePollRun = {
  token: symbol;
  claimStartedAtMs: number;
  acquiredAtMs: number;
};

let activeRun: ActivePollRun | undefined;

export function resetPollingState(): void {
  activeRun = undefined;
}

/**
 * Take the in-process polling lock, or refuse because a different pass already
 * holds it.
 *
 * A retry of the same durable claim (`startedAt` matching `claimStartedAtMs`)
 * supersedes the prior in-process token instead of skipping, so a Temporal
 * retry after an attempt timeout re-acquires its own durable claim rather than
 * stranding `BotState` until the 30-minute staleness bound.
 *
 * The five-minute valve is measured against wall-clock acquisition time
 * (`acquiredAtMs`) for a pass whose process survived but whose call did not
 * release the lock.
 */
export function beginPollingRun(startedAt: Date): symbol | undefined {
  const nowMs = Date.now();
  const claimStartedAtMs = startedAt.getTime();
  if (activeRun !== undefined) {
    const elapsed = nowMs - activeRun.acquiredAtMs;
    if (activeRun.claimStartedAtMs === claimStartedAtMs) {
      logger.warn(
        `Superseding prior in-process poll attempt for the same claim (${Math.round(elapsed / 1000).toString()}s elapsed)`,
      );
    } else if (elapsed <= POLLING_LOCK_TIMEOUT_MS) {
      logger.info(
        `⏸️  Match history polling already in progress (${Math.round(elapsed / 1000).toString()}s elapsed), skipping this run`,
      );
      matchHistoryPollingSkipsTotal.inc({ reason: "concurrent_run" });
      return undefined;
    } else {
      logger.error(
        `⚠️  Polling lock timeout detected after ${Math.round(elapsed / 1000).toString()}s, force-resetting stale lock`,
      );
      matchHistoryPollingSkipsTotal.inc({ reason: "timeout_reset" });
      Sentry.captureMessage(
        "Match history polling lock timeout - force reset",
        {
          level: "warning",
          tags: { source: "match-history-polling" },
          extra: { elapsedMs: elapsed },
        },
      );
    }
  }
  const token = Symbol("postmatch-poll-run");
  activeRun = {
    token,
    claimStartedAtMs,
    acquiredAtMs: nowMs,
  };
  return token;
}

/**
 * Release the in-process lock if owned by `token` (or unconditionally when
 * `token` is omitted). The durable claim is released by the close.
 */
export function endPollingRun(token?: symbol): void {
  if (token === undefined) {
    resetPollingState();
    return;
  }
  if (activeRun?.token === token) {
    activeRun = undefined;
  }
}

/**
 * Take the durable poll claim, or report who holds it.
 *
 * The poll spans a discovery Workflow: discovery, the children it awaits, and
 * the maintenance that closes it. The in-process flag cannot span that — it is
 * released when the discovery Activity returns — so the pass takes a durable
 * claim and hands its identity to the caller, which carries it to the close.
 */
export type OpenedPoll =
  | { outcome: "held"; since: Date | null }
  | { outcome: "opened"; owner: PostMatchPollOwner };

export async function openPostMatchPoll(startedAt: Date): Promise<OpenedPoll> {
  const claim = await claimPostMatchPoll({ startedAt });
  return claim.outcome === "claimed"
    ? { outcome: "opened", owner: claim.owner }
    : { outcome: "held", since: claim.since };
}
