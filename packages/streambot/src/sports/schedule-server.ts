import { timingSafeEqual } from "node:crypto";
import type { LolPlaybackSchedules } from "./playback-schedules.ts";
import type { SportsService } from "./sports-service.ts";

const RECONCILE_PATH = "/internal/sports/reconcile";
/** Scheduled warm-up: re-renders every provider's listing so callers hit a fresh cache. */
const REFRESH_PATH = "/internal/sports/refresh";

function abortError(signal: AbortSignal): Error {
  return signal.reason instanceof Error
    ? signal.reason
    : new Error("Streambot reconciliation deadline exceeded");
}

async function settleOnAbort<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T> {
  if (signal.aborted) throw abortError(signal);
  let removeAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_, reject) => {
    const onAbort = () => {
      reject(abortError(signal));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    removeAbort = () => {
      signal.removeEventListener("abort", onAbort);
    };
  });
  try {
    return await Promise.race([work, aborted]);
  } finally {
    removeAbort?.();
  }
}

export function scheduleHandler(
  token: string,
  schedules: Pick<LolPlaybackSchedules, "reconcile"> | undefined,
  sports: Pick<SportsService, "refreshAll">,
) {
  return async (request: Request) => {
    const expected = Buffer.from(`Bearer ${token}`);
    const provided = Buffer.from(request.headers.get("authorization") ?? "");
    if (
      expected.length !== provided.length ||
      !timingSafeEqual(expected, provided)
    )
      return new Response("Unauthorized", { status: 401 });
    const path = new URL(request.url).pathname;
    if (
      request.method !== "POST" ||
      (path !== RECONCILE_PATH && path !== REFRESH_PATH)
    )
      return new Response("Not found", { status: 404 });
    const signal = AbortSignal.any([
      request.signal,
      AbortSignal.timeout(50_000),
    ]);
    if (path === REFRESH_PATH) {
      try {
        // A render that outlives the deadline still lands in the cache for the next request.
        const providers = await settleOnAbort(sports.refreshAll(), signal);
        return Response.json({ refreshed: true, providers });
      } catch {
        return Response.json({ refreshed: false }, { status: 503 });
      }
    }
    if (schedules === undefined) {
      return Response.json({ reconciled: false }, { status: 503 });
    }
    try {
      // Reconcile must observe the deadline even when an in-flight lookup does not.
      await settleOnAbort(schedules.reconcile(signal), signal);
      return Response.json({ reconciled: true });
    } catch {
      return Response.json({ reconciled: false }, { status: 503 });
    }
  };
}
export function startScheduleServer(
  bootstrap: { token: string; port: number },
  schedules: LolPlaybackSchedules | undefined,
  sports: Pick<SportsService, "refreshAll">,
) {
  return Bun.serve({
    hostname: "0.0.0.0",
    port: bootstrap.port,
    idleTimeout: 60,
    fetch: scheduleHandler(bootstrap.token, schedules, sports),
  });
}
