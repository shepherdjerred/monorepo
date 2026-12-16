import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { LiveMessageSchema } from "@shepherdjerred/artifacts/contract";
import { stalenessOf, widen, type Staleness } from "#client/lib/live-scope.ts";
import { useTRPC, useTRPCClient } from "./api.ts";

/** A tab hidden this long lets its stream go until it is shown again. */
const HIDDEN_PAUSE_MS = 60_000;
/** Bursts of changes (a publish touches several rows) refetch once. */
const COALESCE_MS = 150;

/**
 * Keeps the open page current: one `events.live` tRPC subscription (scoped to
 * a board when there is one), invalidating every query when something
 * changed, or only the waiting header's when an agent connected or left. The
 * stream only wakes a client, so a message carries no data worth reading; the
 * contract schema still rejects a broken frame. Own changes are refetched
 * too, which is harmless: they are idempotent reads. The link reconnects a
 * dropped stream itself, and every (re)connect starts with `resync`.
 */
export function useLiveUpdates(board?: string): void {
  const queryClient = useQueryClient();
  const trpc = useTRPC();
  const client = useTRPCClient();
  useEffect(() => {
    // The two reads behind the waiting header, every input.
    const waiterKeys = [
      trpc.feedback.waiters.pathKey(),
      trpc.feedback.pending.pathKey(),
    ];
    let subscription: { unsubscribe: () => void } | undefined;
    let pause: ReturnType<typeof setTimeout> | undefined;
    let flush: ReturnType<typeof setTimeout> | undefined;
    let stale: Staleness | null = null;

    function refetch(staleness: Staleness = "all"): void {
      stale = widen(stale, staleness);
      clearTimeout(flush);
      flush = setTimeout(() => {
        const scope = stale;
        stale = null;
        if (scope === "waiters")
          for (const queryKey of waiterKeys)
            void queryClient.invalidateQueries({ queryKey });
        else void queryClient.invalidateQueries();
      }, COALESCE_MS);
    }

    function receive(data: unknown): void {
      const message = LiveMessageSchema.safeParse(data);
      if (!message.success) {
        console.error("Live update broke the contract", message.error.message);
        return;
      }
      if (message.data.type === "ready") return;
      refetch(stalenessOf(message.data));
    }

    function open(): void {
      subscription?.unsubscribe();
      subscription = client.events.live.subscribe(
        board === undefined ? {} : { board },
        {
          // A reconnect may have missed changes.
          onStarted: () => {
            refetch();
          },
          onData: receive,
          // The server refused the stream (an unknown board): stay closed
          // until the tab is shown again, as a closed EventSource did.
          onError: () => {
            subscription = undefined;
          },
        },
      );
    }

    function onVisibility(): void {
      clearTimeout(pause);
      if (document.visibilityState === "hidden") {
        pause = setTimeout(() => {
          subscription?.unsubscribe();
          subscription = undefined;
        }, HIDDEN_PAUSE_MS);
      } else if (subscription === undefined) {
        open();
      }
    }

    open();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      clearTimeout(pause);
      clearTimeout(flush);
      subscription?.unsubscribe();
    };
  }, [board, client, queryClient, trpc]);
}
