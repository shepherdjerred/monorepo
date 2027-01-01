import { setTimeout as delay } from "node:timers/promises";
import { Context } from "@temporalio/activity";
import { z } from "zod";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import { ArgoApiError } from "#lib/delivery/argo-client.ts";
import { effectSignal } from "#lib/delivery/model/effect-signal.ts";
import { GuardedArgoCommandError } from "#activities/delivery/argocd.ts";

/** Waits before the second and third attempt of an apply-safety call. */
const RETRY_DELAYS_MS = [5000, 20_000] as const;
/** A resourceVersion conflict, or a gateway with no Argo behind it. */
const TRANSIENT_STATUSES: ReadonlySet<number> = new Set([409, 502, 503, 504]);
const TRANSIENT_CODES: ReadonlySet<string> = new Set([
  "ConnectionClosed",
  "ConnectionRefused",
  "ECONNREFUSED",
  "ECONNRESET",
  "EPIPE",
  "ETIMEDOUT",
]);
/** The same failures as the guarded Argo command prints them. */
const TRANSIENT_OUTPUT =
  /TimeoutError|ConnectionRefused|ECONNREFUSED|ECONNRESET|ETIMEDOUT|socket connection was closed|HTTP 50[234]\b/u;

/** Whether a later attempt of the same call may succeed; a refusal never is. */
export function isTransientArgoError(error: unknown): boolean {
  if (error instanceof GuardedArgoCommandError)
    return (
      !error.output.includes("apply-safety preflight found") &&
      TRANSIENT_OUTPUT.test(error.output)
    );
  if (error instanceof ArgoApiError)
    return TRANSIENT_STATUSES.has(error.status);
  if (error instanceof Error && error.name === "TimeoutError") return true;
  const coded = z.object({ code: z.string() }).safeParse(error);
  return coded.success && TRANSIENT_CODES.has(coded.data.code);
}

/**
 * Repeats `run` after a transient Argo failure, heartbeating throughout.
 * Cancellation or a lost lease ends the wait and is never retried.
 */
export async function retryTransientArgo<T>(
  details: { operationId: string; application: string },
  run: () => Promise<T>,
): Promise<T> {
  const context = Context.current();
  const signal = effectSignal();
  const attemptFrom = async (attempt: number): Promise<T> => {
    signal.throwIfAborted();
    context.heartbeat(details);
    try {
      return await run();
    } catch (error) {
      const wait = RETRY_DELAYS_MS[attempt];
      if (wait === undefined || signal.aborted || !isTransientArgoError(error))
        throw error;
      context.log.warn("Transient ArgoCD failure; retrying", {
        ...details,
        attempt: attempt + 1,
        error,
      });
      await delay(wait, undefined, { signal });
      return await attemptFrom(attempt + 1);
    }
  };
  return await withActivityHeartbeat(
    {
      intervalMs: 10_000,
      heartbeat: () => {
        context.heartbeat(details);
      },
    },
    () => attemptFrom(0),
  );
}
