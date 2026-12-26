import type { Pool, PoolClient } from "pg";
import type {
  ReadRecovery,
  ReadRecoveryEvent,
} from "@shepherdjerred/flags/store-shared.ts";
import { describeCheckFailure } from "./database.ts";

export type ReadRecoveryLimits = {
  /** Without an answer by then, a connection is presumed dead. */
  readonly firstAttemptMs: number;
  /** For the whole read, a repeat included. */
  readonly totalMs: number;
  /** How long no unanswered read is repeated after a repeat did not help. */
  readonly pauseMs: number;
};

/**
 * Reads take milliseconds, and `/readyz` already calls a database that needs
 * 750 ms unreachable. When stuck reads hold the whole pool, a repeat gets a
 * connection only once `query_timeout` (6 s) closes theirs. The total leaves
 * 2.5 s after that for a busy pod to connect and answer them all, and stays
 * below the 10 s after which the TypeScript flag client and Bun's server give
 * up on the request. The Storm plugin (3 s) and Charts (2 s) give up earlier;
 * the first repeat, after 1 s, is what reaches them.
 */
export const FLAGS_READ_LIMITS: ReadRecoveryLimits = {
  firstAttemptMs: 1000,
  totalMs: 8500,
  pauseMs: 30_000,
};

/** What `pg` says, without a code, when a connection is gone. */
const LOST_CONNECTION_MESSAGES: ReadonlySet<string> = new Set([
  "Query read timeout",
  "Connection terminated",
  "Connection terminated unexpectedly",
  "Client has encountered a connection error and is not queryable",
]);

/** PostgreSQL ended the session: `admin_shutdown` and `crash_shutdown`. */
const LOST_CONNECTION_STATES: ReadonlySet<string> = new Set(["57P01", "57P02"]);

/**
 * Whether an established connection went away. A refused or slow connect, a
 * cancelled statement, and every other answer from PostgreSQL are not that:
 * a second attempt would only repeat them.
 */
export function isLostConnection(error: unknown): boolean {
  const { code, sqlState } = describeCheckFailure(error);
  if (code === "P1017") return true;
  if (sqlState !== undefined) return LOST_CONNECTION_STATES.has(sqlState);
  return error instanceof Error && LOST_CONNECTION_MESSAGES.has(error.message);
}

class NoAnswerError extends Error {
  override readonly name = "NoAnswerError";
}

/** Whether PostgreSQL answered `read` in the end, be it with an error. */
async function wasAnswered(read: Promise<unknown>): Promise<boolean> {
  try {
    await read;
    return true;
  } catch (error) {
    return (
      describeCheckFailure(error).sqlState !== undefined &&
      !isLostConnection(error)
    );
  }
}

/** Waits for `work` no longer than `limitMs`. Does not stop the work. */
async function within<T>(work: Promise<T>, limitMs: number): Promise<T> {
  const timeout = Promise.withResolvers<never>();
  const timer = setTimeout(() => {
    timeout.reject(
      new NoAnswerError(
        `PostgreSQL did not answer a read in ${String(limitMs)} ms`,
      ),
    );
  }, limitMs);
  try {
    return await Promise.race([work, timeout.promise]);
  } finally {
    clearTimeout(timer);
  }
}

/** The answer of `first`, or whatever comes of `second` if it has none. */
async function answerOr<T>(
  first: Promise<T>,
  second: Promise<T>,
  onAnswer: () => void,
): Promise<T> {
  try {
    const answer = await first;
    onAnswer();
    return answer;
  } catch {
    return second;
  }
}

/**
 * Closes the pool's idle connections that have not answered since a given
 * time. It checks them out as any query would, so a connection that a write
 * or a transaction holds is never touched.
 */
export function createIdleConnectionReset(
  pool: Pool,
  onReset?: () => void,
): (since: number) => Promise<void> {
  const answeredAt = new WeakMap<PoolClient, number>();
  pool.on("release", (error, client) => {
    // `pg` types the error as always present; a healthy release has none.
    if (!(error instanceof Error)) answeredAt.set(client, performance.now());
  });

  async function reset(since: number): Promise<void> {
    // Each queued request takes an idle connection first, so asking for more
    // would open new ones.
    const available = Math.max(0, pool.idleCount - pool.waitingCount);
    // The pool hands out the latest used first. Hold them all, or a healthy
    // one that is returned early comes round again in place of a dead one.
    const checkouts = await Promise.allSettled(
      Array.from({ length: available }, () => pool.connect()),
    );
    let closed = 0;
    for (const checkout of checkouts) {
      if (checkout.status === "rejected") continue;
      const client = checkout.value;
      const dead = (answeredAt.get(client) ?? 0) < since;
      client.release(dead);
      if (dead) closed += 1;
    }
    if (closed > 0) {
      onReset?.();
      console.warn(
        JSON.stringify({
          message: "flags_database_idle_connections_reset",
          service: "flags",
          closed,
        }),
      );
    }
  }

  let running: Promise<void> | undefined;
  async function run(since: number): Promise<void> {
    try {
      await reset(since);
    } finally {
      running = undefined;
    }
  }
  return async (since) => {
    // Reads that fail together share one reset.
    running ??= run(since);
    await running;
  };
}

/**
 * When the network drops connections without closing them, every idle one is
 * dead, and each read would find that out alone after `query_timeout`. The
 * first read to get no answer closes the idle rest, then runs again on a new
 * connection. Only for reads: a write whose connection dies may have been
 * committed.
 *
 * The first run is not cancelled: PostgreSQL finishes it or cancels it at
 * `statement_timeout`. So that a slow database is not asked everything twice,
 * unanswered reads are left to finish for `pauseMs` once a first run turned
 * out to be alive, or a repeat got no answer either. A connection that is
 * known to be lost is always replaced.
 */
export function createReadRecovery(
  pool: Pool,
  limits: ReadRecoveryLimits = FLAGS_READ_LIMITS,
): ReadRecovery {
  const observers: ((event: ReadRecoveryEvent) => void)[] = [];
  const notify = (event: ReadRecoveryEvent) => {
    for (const observer of observers) observer(event);
  };
  const resetIdleConnections = createIdleConnectionReset(pool, () => {
    notify({ kind: "reset" });
  });
  let pausedUntil = 0;
  const pause = () => {
    pausedUntil = performance.now() + limits.pauseMs;
  };
  async function pauseIfAnswered(read: Promise<unknown>): Promise<void> {
    if (await wasAnswered(read)) pause();
  }

  const run: ReadRecovery["run"] = async (read) => {
    const startedAt = performance.now();
    const paused = startedAt < pausedUntil;
    const first = read();
    let unanswered: boolean;
    try {
      return await within(
        first,
        paused ? limits.totalMs : limits.firstAttemptMs,
      );
    } catch (error) {
      unanswered = error instanceof NoAnswerError;
      if (unanswered ? paused : !isLostConnection(error)) throw error;
    }
    if (unanswered) void pauseIfAnswered(first);
    // A connection that answered during the second half of the wait was opened
    // after the drop. One that answered earlier may have been dropped since.
    await resetIdleConnections(
      Math.max(startedAt, performance.now() - limits.firstAttemptMs / 2),
    );

    const second = read();
    let outcome: "answered" | "slow" = "answered";
    // The first run failing later says nothing about the second.
    const work = unanswered
      ? Promise.race([
          answerOr(first, second, () => {
            outcome = "slow";
          }),
          second,
        ])
      : second;
    try {
      const answer = await within(
        work,
        limits.totalMs - (performance.now() - startedAt),
      );
      notify({ kind: "retry", outcome });
      return answer;
    } catch (error) {
      notify({ kind: "retry", outcome: "failed" });
      if (error instanceof NoAnswerError) pause();
      throw error;
    }
  };

  return {
    run,
    observe: (observer) => {
      observers.push(observer);
    },
  };
}
