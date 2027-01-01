import { useCallback, useState, useSyncExternalStore } from "react";
import { announceStatus } from "#src/sync/announcer.ts";

type ClipboardCopyState = "idle" | "copied" | "failed";

type ClipboardCopyStore = {
  readonly subscribe: (listener: () => void) => () => void;
  readonly getSnapshot: () => ClipboardCopyState;
  readonly copy: (text: string, resetMs: number) => Promise<void>;
};

const getIdleSnapshot = (): ClipboardCopyState => "idle";

function createClipboardCopyStore(): ClipboardCopyStore {
  let state: ClipboardCopyState = "idle";
  let timer: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<() => void>();

  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  const setState = (next: ClipboardCopyState) => {
    if (state === next) return;
    state = next;
    for (const listener of listeners) listener();
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) clearTimer();
      };
    },
    getSnapshot: () => state,
    copy: async (text, resetMs) => {
      if (text === "") return;
      clearTimer();
      try {
        await navigator.clipboard.writeText(text);
        setState("copied");
        announceStatus("Copied");
      } catch {
        setState("failed");
        announceStatus("Copy failed");
      }
      if (listeners.size > 0) {
        timer = setTimeout(() => {
          timer = null;
          setState("idle");
        }, resetMs);
      }
    },
  };
}

export function useClipboardCopy(resetMs = 1800): {
  readonly state: ClipboardCopyState;
  readonly copied: boolean;
  readonly copy: (text: string) => Promise<void>;
} {
  const [store] = useState(createClipboardCopyStore);
  const state = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    getIdleSnapshot,
  );
  const copy = useCallback(
    (text: string) => store.copy(text, resetMs),
    [store, resetMs],
  );

  return { state, copied: state === "copied", copy };
}
