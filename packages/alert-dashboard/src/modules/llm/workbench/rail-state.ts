import { useCallback, useState, useSyncExternalStore } from "react";

const STORAGE_KEY = "hub-llm-rail-open";
/** Below this the rail would squeeze the page, so it starts closed. */
const WIDE_QUERY = "(width > 1100px)";

function readChoice(): boolean | null {
  try {
    const stored = globalThis.localStorage.getItem(STORAGE_KEY);
    return stored === null ? null : stored === "true";
  } catch {
    // Blocked storage: the choice lasts for this page only.
    return null;
  }
}

function subscribe(onChange: () => void): () => void {
  const query = globalThis.matchMedia(WIDE_QUERY);
  query.addEventListener("change", onChange);
  return () => {
    query.removeEventListener("change", onChange);
  };
}

/** Whether the rail shows. A wide screen remembers the reader's choice. */
export function useRailOpen(): {
  readonly open: boolean;
  readonly toggle: () => void;
} {
  const wide = useSyncExternalStore(
    subscribe,
    () => globalThis.matchMedia(WIDE_QUERY).matches,
  );
  const [wideChoice, setWideChoice] = useState(readChoice);
  const [narrowOpen, setNarrowOpen] = useState(false);
  const open = wide ? (wideChoice ?? true) : narrowOpen;
  const toggle = useCallback(() => {
    if (!wide) {
      setNarrowOpen(!open);
      return;
    }
    setWideChoice(!open);
    try {
      globalThis.localStorage.setItem(STORAGE_KEY, String(!open));
    } catch {
      // Blocked storage: the choice lasts for this page only.
    }
  }, [open, wide]);
  return { open, toggle };
}
