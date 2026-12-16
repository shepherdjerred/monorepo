import { useSyncExternalStore } from "react";
import { focusManager, type QueryClient } from "@tanstack/react-query";
import type { ChangeFeedEvent } from "#shared/hub/change-contract.ts";
import { keysForChange } from "./change-keys.ts";

export type FeedStatus = "connecting" | "live" | "reconnecting";

const CHANGE_COALESCE_MS = 150;
const FALLBACK_POLL_MS = 30_000;

/**
 * How long a refused or ended stream waits before it subscribes again: the
 * 3 s the REST stream asked `EventSource` to wait (`retry: 3000`). A dropped
 * connection reconnects on `EventSource`'s own schedule, as it did.
 */
const RESUBSCRIBE_MS = 3000;

/** What a subscription reports; the tRPC client's callbacks, narrowed. */
export type ChangeFeedHandlers = {
  onData: (event: ChangeFeedEvent) => void;
  /** The connection dropped; `EventSource` is reconnecting. */
  onConnectionLost: () => void;
  /** The subscription ended for good; the feed subscribes again. */
  onClosed: () => void;
};

/** Opens the `events.changes` subscription; returns its unsubscribe. */
export type SubscribeToChanges = (handlers: ChangeFeedHandlers) => () => void;

/**
 * The tRPC subscription of committed Delivery changes. Rapid bursts (such as
 * CI registering dozens of pending builds) coalesce into one deduplicated
 * batch of query invalidations; a reconnect refetches everything, because
 * changes made while disconnected are not replayed.
 */
export function createChangeFeed(
  queryClient: QueryClient,
  subscribe: SubscribeToChanges,
  options?: { coalesceMs?: number; resubscribeMs?: number },
) {
  const coalesceMs = options?.coalesceMs ?? CHANGE_COALESCE_MS;
  const resubscribeMs = options?.resubscribeMs ?? RESUBSCRIBE_MS;
  let status: FeedStatus = "connecting";
  let missed = false;
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let pollTimer: ReturnType<typeof setInterval> | undefined;
  const pendingKeys = new Map<string, readonly unknown[]>();
  const listeners = new Set<() => void>();
  function set(next: FeedStatus) {
    status = next;
    for (const listener of listeners) listener();
  }
  function clearPending() {
    if (flushTimer !== undefined) {
      clearTimeout(flushTimer);
      flushTimer = undefined;
    }
    pendingKeys.clear();
  }
  function flushPending() {
    flushTimer = undefined;
    const keys = [...pendingKeys.values()];
    pendingKeys.clear();
    for (const queryKey of keys)
      void queryClient.invalidateQueries({ queryKey });
  }
  function scheduleInvalidations(keys: readonly (readonly unknown[])[]) {
    for (const queryKey of keys)
      pendingKeys.set(JSON.stringify(queryKey), queryKey);
    flushTimer ??= setTimeout(flushPending, coalesceMs);
  }
  function startPolling() {
    pollTimer ??= setInterval(() => {
      if (focusManager.isFocused())
        void queryClient.refetchQueries(
          { type: "active" },
          { cancelRefetch: false },
        );
    }, FALLBACK_POLL_MS);
  }
  function lost() {
    missed = true;
    startPolling();
    set("reconnecting");
  }
  function onData(event: ChangeFeedEvent) {
    switch (event.type) {
      case "ready": {
        clearInterval(pollTimer);
        pollTimer = undefined;
        if (missed) {
          clearPending();
          void queryClient.invalidateQueries();
        }
        missed = false;
        set("live");
        return;
      }
      case "change": {
        scheduleInvalidations(keysForChange(event.change));
        return;
      }
      case "resync": {
        clearPending();
        void queryClient.invalidateQueries();
        return;
      }
    }
  }
  function start() {
    startPolling();
    subscribe({
      onData,
      onConnectionLost: lost,
      onClosed: () => {
        lost();
        setTimeout(start, resubscribeMs);
      },
    });
  }
  return {
    start,
    getSnapshot: () => status,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
export type ChangeFeed = ReturnType<typeof createChangeFeed>;

export function useFeedStatus(feed: ChangeFeed) {
  return useSyncExternalStore(
    (listener) => feed.subscribe(listener),
    () => feed.getSnapshot(),
  );
}
