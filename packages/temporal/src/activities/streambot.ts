import { setTimeout as delay } from "node:timers/promises";
import { Context } from "@temporalio/activity";
import { z } from "zod";
import {
  postStreambotReconcile,
  settleOnAbort,
} from "./streambot-reconcile-request.ts";

const BootstrapSchema = z.object({
  STREAMBOT_INTERNAL_URL: z.url(),
  STREAMBOT_SCHEDULER_TOKEN: z.string().min(32),
});

const ProviderRefreshSchema = z.union([
  z.strictObject({
    ok: z.literal(true),
    events: z.number().int().nonnegative(),
    durationMs: z.number().nonnegative(),
  }),
  z.strictObject({
    ok: z.literal(false),
    durationMs: z.number().nonnegative(),
  }),
]);

const SportsRefreshSchema = z.strictObject({
  refreshed: z.literal(true),
  providers: z.partialRecord(
    z.enum(["streameast", "tvsportslive", "lolesports"]),
    ProviderRefreshSchema,
  ),
});

export type StreambotSportsRefresh = z.infer<typeof SportsRefreshSchema>;

export async function reconcileStreambotPlayback(): Promise<void> {
  const bootstrap = BootstrapSchema.parse(Bun.env);
  // One deadline covers every connection attempt, retry delay, and response
  // body read, keeping the whole reconcile inside the Activity's 75-second
  // start-to-close timeout.
  const signal = AbortSignal.any([
    Context.current().cancellationSignal,
    AbortSignal.timeout(55_000),
  ]);
  const response = await postStreambotReconcile({
    url: new URL(
      "/internal/sports/reconcile",
      bootstrap.STREAMBOT_INTERNAL_URL,
    ),
    token: bootstrap.STREAMBOT_SCHEDULER_TOKEN,
    signal,
    fetch: (url, init) => fetch(url, init),
    sleep: (milliseconds, requestSignal) =>
      delay(milliseconds, undefined, { signal: requestSignal }),
  });
  if (!response.ok)
    throw new Error(
      `Streambot reconciliation failed: HTTP ${String(response.status)}`,
    );
  const body = await settleOnAbort(response.json(), signal);
  z.object({ reconciled: z.literal(true) }).parse(body);
}

/**
 * Re-render Streambot's sports listings so the next viewer reads a warm cache and the browser stays
 * warm. Idempotent: a refresh only replaces cached listings, so a retried request is harmless.
 */
export async function refreshStreambotSportsListings(): Promise<StreambotSportsRefresh> {
  const bootstrap = BootstrapSchema.parse(Bun.env);
  const signal = AbortSignal.any([
    Context.current().cancellationSignal,
    AbortSignal.timeout(55_000),
  ]);
  const response = await postStreambotReconcile({
    url: new URL("/internal/sports/refresh", bootstrap.STREAMBOT_INTERNAL_URL),
    token: bootstrap.STREAMBOT_SCHEDULER_TOKEN,
    signal,
    fetch: (url, init) => fetch(url, init),
    sleep: (milliseconds, requestSignal) =>
      delay(milliseconds, undefined, { signal: requestSignal }),
  });
  if (!response.ok)
    throw new Error(
      `Streambot sports refresh failed: HTTP ${String(response.status)}`,
    );
  return SportsRefreshSchema.parse(
    await settleOnAbort(response.json(), signal),
  );
}
