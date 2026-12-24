/**
 * One ledger report at a time, for all tabs together. A wide range makes the
 * gateway's database read millions of rows, so the gateway refuses reports that
 * wait too long for their turn. A page has many panels: waiting here instead
 * keeps their order. A page that leaves cancels its report, which the gateway
 * then stops.
 */
import type { Context } from "hono";

import {
  PRIVATE_HEADERS,
  REPORT_TIMEOUT_MS,
  sendUpstream,
  type SendUpstream,
} from "#modules/llm/server-payload.ts";

const WAIT_LIMIT_MS = 20_000;
const RETRY_AFTER_SECONDS = 2;

export type ReportQueue = {
  /** Null when the caller left, or waited too long, before its turn. */
  readonly run: <T>(
    caller: AbortSignal,
    work: () => Promise<T>,
  ) => Promise<T | null>;
};

export function createReportQueue(waitLimitMs = WAIT_LIMIT_MS): ReportQueue {
  const waiting = new Set<() => void>();
  let busy = false;

  const acquire = (caller: AbortSignal): Promise<boolean> => {
    if (caller.aborted) return Promise.resolve(false);
    if (!busy) {
      busy = true;
      return Promise.resolve(true);
    }
    return new Promise((resolve) => {
      const settle = (granted: boolean): void => {
        clearTimeout(timer);
        caller.removeEventListener("abort", leave);
        waiting.delete(take);
        resolve(granted);
      };
      const take = (): void => {
        settle(true);
      };
      const leave = (): void => {
        settle(false);
      };
      const timer = setTimeout(leave, waitLimitMs);
      caller.addEventListener("abort", leave, { once: true });
      waiting.add(take);
    });
  };

  const release = (): void => {
    const [next] = waiting;
    if (next === undefined) busy = false;
    else next();
  };

  return {
    run: async (caller, work) => {
      if (!(await acquire(caller))) return null;
      try {
        return await work();
      } finally {
        release();
      }
    },
  };
}

function busyResponse(context: Context): Response {
  return context.json({ error: "Other LLM reports are still running" }, 503, {
    ...PRIVATE_HEADERS,
    "retry-after": String(RETRY_AFTER_SECONDS),
  });
}

export function queuedReports(queue = createReportQueue()): SendUpstream {
  return async (context, runtime, options) => {
    const caller = context.req.raw.signal;
    const response = await queue.run(caller, () =>
      sendUpstream(context, runtime, {
        ...options,
        timeoutMs: REPORT_TIMEOUT_MS,
      }),
    );
    return response ?? busyResponse(context);
  };
}
