import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Icon } from "#ui/icons.tsx";
import type { UndoAction } from "./undo.ts";

export const DEFAULT_UNDO_AUTO_DISMISS_MS = 6000;
export const DEFAULT_UNDO_EXIT_MS = 140;

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "radio",
  "reset",
  "submit",
]);

export type AutoDismissTimer = {
  start: () => void;
  pause: () => void;
  resume: () => void;
  reset: (durationMs?: number) => void;
  cancel: () => void;
  remaining: () => number;
};

export function createAutoDismissTimer(
  durationMs: number,
  onExpire: () => void,
  now: () => number = Date.now,
): AutoDismissTimer {
  let remainingMs = durationMs;
  let startedAt: number | null = null;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  let paused = false;
  let expired = false;

  function clearHandle(): void {
    if (timerId !== null) {
      clearTimeout(timerId);
      timerId = null;
    }
  }

  function schedule(): void {
    clearHandle();
    if (paused || expired) return;
    const delay = Math.max(0, remainingMs);
    startedAt = now();
    timerId = setTimeout(() => {
      timerId = null;
      startedAt = null;
      remainingMs = 0;
      expired = true;
      onExpire();
    }, delay);
  }

  function start(): void {
    if (expired) return;
    schedule();
  }

  function pause(): void {
    if (paused || expired) return;
    paused = true;
    if (startedAt !== null) {
      remainingMs = Math.max(0, remainingMs - (now() - startedAt));
      startedAt = null;
    }
    clearHandle();
  }

  function resume(): void {
    if (!paused || expired) return;
    paused = false;
    schedule();
  }

  function reset(nextDuration = durationMs): void {
    clearHandle();
    remainingMs = nextDuration;
    startedAt = null;
    expired = false;
    if (!paused) schedule();
  }

  function cancel(): void {
    clearHandle();
    startedAt = null;
    expired = true;
  }

  function remaining(): number {
    if (expired) return 0;
    if (startedAt === null) return remainingMs;
    return Math.max(0, remainingMs - (now() - startedAt));
  }

  return { start, pause, resume, reset, cancel, remaining };
}

export type ShortcutTargetLike = {
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
  closest?: (selector: string) => unknown;
};

export type UndoShortcutEventLike = {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  defaultPrevented: boolean;
  isComposing?: boolean;
  target: EventTarget | ShortcutTargetLike | null;
};

function readStringProp(target: object, key: string): string | undefined {
  const value: unknown = Reflect.get(target, key);
  return typeof value === "string" ? value : undefined;
}

export function isEditableShortcutTarget(
  target: EventTarget | ShortcutTargetLike | null,
): boolean {
  if (target === null || typeof target !== "object") return false;
  if (Reflect.get(target, "isContentEditable") === true) return true;
  const tag = readStringProp(target, "tagName")?.toUpperCase();
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const inputType = (readStringProp(target, "type") ?? "text").toLowerCase();
    return !NON_TEXT_INPUT_TYPES.has(inputType);
  }
  const closest: unknown = Reflect.get(target, "closest");
  if (typeof closest === "function") {
    const editableAncestor: unknown = Reflect.apply(closest, target, [
      "textarea, select, [contenteditable]:not([contenteditable='false'])",
    ]);
    if (editableAncestor !== null && editableAncestor !== undefined) {
      return true;
    }
  }
  return false;
}

export function isUndoShortcutEvent(
  event: UndoShortcutEventLike,
  hasOpenModal = false,
): boolean {
  if (hasOpenModal || event.defaultPrevented || event.isComposing === true) {
    return false;
  }
  if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) {
    return false;
  }
  if (event.key.toLowerCase() !== "z") return false;
  return !isEditableShortcutTarget(event.target);
}

function prefersReducedMotion(): boolean {
  return (
    typeof globalThis.matchMedia === "function" &&
    globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

export type UndoSnackbarProps = {
  undo: UndoAction | null;
  onUndo: () => Promise<void> | void;
  onDismiss: () => void;
  autoDismissMs?: number;
  exitDurationMs?: number;
};

function createExitRetentionStore() {
  let remembered: UndoAction | null = null;
  let exiting: UndoAction | null = null;
  let exitTimer: ReturnType<typeof setTimeout> | undefined;
  const subscribers = new Set<() => void>();
  const notify = () => {
    subscribers.forEach((fn) => {
      fn();
    });
  };
  const stopExitTimer = () => {
    if (exitTimer !== undefined) {
      globalThis.clearTimeout(exitTimer);
      exitTimer = undefined;
    }
  };
  return {
    getSnapshot: () => exiting,
    subscribe: (fn: () => void) => {
      subscribers.add(fn);
      return () => {
        subscribers.delete(fn);
        if (subscribers.size === 0) stopExitTimer();
      };
    },
    sync: (
      undo: UndoAction | null,
      shouldAnimateExit: boolean,
      exitDurationMs: number,
    ) => {
      stopExitTimer();
      if (undo !== null) {
        remembered = undo;
        if (exiting !== null) {
          exiting = null;
          notify();
        }
        return;
      }
      if (shouldAnimateExit && remembered !== null) {
        exiting = remembered;
        notify();
        exitTimer = globalThis.setTimeout(() => {
          exitTimer = undefined;
          remembered = null;
          exiting = null;
          notify();
        }, exitDurationMs);
      } else if (exiting !== null) {
        remembered = null;
        exiting = null;
        notify();
      }
    },
  };
}

export function UndoSnackbar(props: UndoSnackbarProps) {
  const {
    undo,
    onUndo,
    onDismiss,
    autoDismissMs = DEFAULT_UNDO_AUTO_DISMISS_MS,
    exitDurationMs = DEFAULT_UNDO_EXIT_MS,
  } = props;
  const shouldAnimateExit = exitDurationMs > 0 && !prefersReducedMotion();
  const [exitStore] = useState(createExitRetentionStore);
  const exitingUndo = useSyncExternalStore(
    exitStore.subscribe,
    exitStore.getSnapshot,
    () => null,
  );
  const rendered = undo ?? (shouldAnimateExit ? exitingUndo : null);
  const exiting = undo === null && rendered !== null;
  const hoveredRef = useRef(false);
  const focusedRef = useRef(false);
  const timerRef = useRef<AutoDismissTimer | null>(null);
  const onDismissRef = useRef(onDismiss);
  useEffect(() => {
    onDismissRef.current = onDismiss;
  }, [onDismiss]);

  const syncPauseState = useCallback(() => {
    const timer = timerRef.current;
    if (timer === null) return;
    if (hoveredRef.current || focusedRef.current) timer.pause();
    else timer.resume();
  }, []);

  useEffect(() => {
    exitStore.sync(undo, shouldAnimateExit, exitDurationMs);
  }, [exitDurationMs, exitStore, shouldAnimateExit, undo]);

  useEffect(() => {
    if (undo === null) {
      timerRef.current?.cancel();
      timerRef.current = null;
      hoveredRef.current = false;
      focusedRef.current = false;
      return;
    }
    const timer = createAutoDismissTimer(autoDismissMs, () => {
      onDismissRef.current();
    });
    timerRef.current = timer;
    if (hoveredRef.current || focusedRef.current) timer.pause();
    timer.start();
    return () => {
      timer.cancel();
      timerRef.current = null;
    };
  }, [autoDismissMs, undo]);

  useEffect(() => {
    if (undo === null) return;
    function handleKeyDown(event: KeyboardEvent): void {
      const hasModal = document.querySelector("dialog[open]") !== null;
      if (!isUndoShortcutEvent(event, hasModal)) return;
      event.preventDefault();
      void onUndo();
    }
    globalThis.addEventListener("keydown", handleKeyDown);
    return () => {
      globalThis.removeEventListener("keydown", handleKeyDown);
    };
  }, [onUndo, undo]);

  if (rendered === null) return null;

  return (
    <div
      className="undo-bar"
      role="status"
      aria-live="polite"
      data-state={exiting ? "exiting" : "open"}
      onMouseEnter={() => {
        hoveredRef.current = true;
        syncPauseState();
      }}
      onMouseLeave={() => {
        hoveredRef.current = false;
        syncPauseState();
      }}
      onFocus={() => {
        focusedRef.current = true;
        syncPauseState();
      }}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          focusedRef.current = false;
          syncPauseState();
        }
      }}
    >
      <span className="undo-bar-label">{rendered.label}</span>
      <button
        type="button"
        className="undo-bar-action"
        disabled={exiting}
        onClick={() => {
          void onUndo();
        }}
      >
        Undo
      </button>
      <button
        type="button"
        className="undo-bar-dismiss"
        aria-label="Dismiss"
        disabled={exiting}
        onClick={onDismiss}
      >
        <Icon name="close" />
      </button>
    </div>
  );
}
