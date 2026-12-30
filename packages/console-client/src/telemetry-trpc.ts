import type { TRPCLink } from "@trpc/client";
import type { AnyTRPCRouter } from "@trpc/server";
import { observable } from "@trpc/server/observable";
import { defaultMonotonicNow } from "./telemetry-transport.ts";
import {
  getActiveTelemetryMonotonicNow,
  recordConsoleSlowApiCall,
} from "./telemetry.ts";

function isAbortError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (error.name === "AbortError") return true;
  return error.cause instanceof Error && error.cause.name === "AbortError";
}

/**
 * Internal tRPC link attached by `createConsoleTRPCClient` to record slow
 * queries and mutations (`>= 500 ms`) when console telemetry is active.
 */
export function createConsoleTelemetryLink<
  TRouter extends AnyTRPCRouter,
>(options: { readonly batched: boolean }): TRPCLink<TRouter> {
  let currentTick: { size: number } | undefined;

  const claimTick = (): { readonly size: number } => {
    if (!options.batched) return { size: 1 };
    if (currentTick === undefined) {
      const tick = { size: 0 };
      currentTick = tick;
      queueMicrotask(() => {
        currentTick = undefined;
      });
    }
    currentTick.size += 1;
    return currentTick;
  };

  return () =>
    ({ op, next }) => {
      if (op.type === "subscription") return next(op);
      const startedAt =
        getActiveTelemetryMonotonicNow() ?? defaultMonotonicNow();
      const tick = claimTick();
      return observable((observer) => {
        let settled = false;
        const finish = (outcome: "ok" | "error" | "aborted"): void => {
          if (settled) return;
          settled = true;
          const nowMs =
            getActiveTelemetryMonotonicNow() ?? defaultMonotonicNow();
          recordConsoleSlowApiCall({
            procedure: op.path,
            outcome,
            durationMs: nowMs - startedAt,
            batchSize: tick.size,
            optional: op.context["telemetryOptional"] === true,
          });
        };

        const subscription = next(op).subscribe({
          next(value) {
            finish("ok");
            observer.next(value);
          },
          error(error) {
            finish(isAbortError(error) ? "aborted" : "error");
            observer.error(error);
          },
          complete() {
            finish("ok");
            observer.complete();
          },
        });

        return () => {
          finish("aborted");
          subscription.unsubscribe();
        };
      });
    };
}
