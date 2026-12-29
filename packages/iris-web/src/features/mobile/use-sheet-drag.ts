import {
  useCallback,
  useEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from "react";
import { triggerHaptic } from "#src/features/mobile/haptics.ts";
import { useLatestRef } from "#src/sync/use-latest-ref.ts";

const DRAG_START_MIN_DY = 6;
const DRAG_AXIS_RATIO = 1.15;
const DRAG_DISMISS_MIN_DY = 90;
const DRAG_DISMISS_MIN_VELOCITY = 0.55;
const DRAG_PROGRESS_DISTANCE = 220;

const KEYBOARD_SWIPE_MIN_DY = 48;
const KEYBOARD_SWIPE_AXIS_RATIO = 1.4;
const INTERACTIVE_SELECTOR = "button, a, input, select, textarea";

export type LiveSheetDragOptions = {
  readonly sheetRef: RefObject<HTMLElement | null>;
  readonly onClose: () => void;
  readonly scrollBodyRef?: RefObject<HTMLElement | null> | undefined;
  readonly enabled?: boolean | undefined;
};

export type LiveSheetDragHandlers = {
  readonly onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerMove: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
};

export type ComposerKeyboardSwipeHandlers = {
  readonly onPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerUp: (event: ReactPointerEvent<HTMLElement>) => void;
  readonly onPointerCancel: (event: ReactPointerEvent<HTMLElement>) => void;
};

type SheetDragState = {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
  lastY: number;
  lastTime: number;
  velocityY: number;
  dragging: boolean;
  crossedThreshold: boolean;
};

type KeyboardSwipeStart = {
  readonly pointerId: number;
  readonly x: number;
  readonly y: number;
  readonly startedOnTextarea: boolean;
  readonly initialScrollTop: number;
};

function getEventTime(event: ReactPointerEvent<HTMLElement>): number {
  return event.timeStamp > 0 ? event.timeStamp : performance.now();
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  return (
    target instanceof Element && target.closest(INTERACTIVE_SELECTOR) !== null
  );
}

function capturePointerSafely(el: HTMLElement, pointerId: number): void {
  try {
    el.setPointerCapture(pointerId);
  } catch {
    // Synthetic pointer events in tests may lack an active pointer.
  }
}

function releasePointerSafely(el: HTMLElement, pointerId: number): void {
  try {
    el.releasePointerCapture(pointerId);
  } catch {
    // Ignore synthetic events or elements without active capture.
  }
}

function applySheetDragStyles(sheet: HTMLElement, dy: number): void {
  const clampedDy = Math.max(0, dy);
  const progress = Math.min(1, clampedDy / DRAG_PROGRESS_DISTANCE);
  sheet.style.setProperty(
    "--sheet-drag-y",
    `${String(Math.round(clampedDy))}px`,
  );
  sheet.style.setProperty("--sheet-drag-progress", String(progress));
}

function clearSheetDragStyles(sheet: HTMLElement | null): void {
  if (sheet === null) return;
  delete sheet.dataset["dragging"];
  sheet.style.removeProperty("--sheet-drag-y");
  sheet.style.removeProperty("--sheet-drag-progress");
}

export function useLiveSheetDrag(
  opts: LiveSheetDragOptions,
): LiveSheetDragHandlers {
  const { sheetRef, scrollBodyRef } = opts;
  const enabled = opts.enabled ?? true;
  const dragRef = useRef<SheetDragState | null>(null);
  const onCloseRef = useLatestRef(opts.onClose);

  useEffect(() => {
    if (!enabled) {
      dragRef.current = null;
      clearSheetDragStyles(sheetRef.current);
    }
    return () => {
      dragRef.current = null;
      clearSheetDragStyles(sheetRef.current);
    };
  }, [enabled, sheetRef]);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (!enabled) return;
      if (event.pointerType === "mouse" && event.button !== 0) return;
      if (isInteractiveTarget(event.target)) return;
      const scrollBody = scrollBodyRef?.current;
      if (
        scrollBody !== null &&
        scrollBody !== undefined &&
        scrollBody.scrollTop > 0
      ) {
        return;
      }
      const now = getEventTime(event);
      dragRef.current = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        lastY: event.clientY,
        lastTime: now,
        velocityY: 0,
        dragging: false,
        crossedThreshold: false,
      };
      capturePointerSafely(event.currentTarget, event.pointerId);
    },
    [enabled, scrollBodyRef],
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const state = dragRef.current;
      const sheet = sheetRef.current;
      if (state === null || sheet === null) return;
      if (state.pointerId !== event.pointerId) return;

      const dy = event.clientY - state.startY;
      const dx = Math.abs(event.clientX - state.startX);

      if (!state.dragging) {
        if (dy <= DRAG_START_MIN_DY || dy <= dx * DRAG_AXIS_RATIO) return;
        state.dragging = true;
        sheet.dataset["dragging"] = "true";
      }

      const now = getEventTime(event);
      const dt = now - state.lastTime;
      if (dt > 0) {
        state.velocityY = (event.clientY - state.lastY) / dt;
      }
      state.lastY = event.clientY;
      state.lastTime = now;
      const pastThreshold = dy >= DRAG_DISMISS_MIN_DY;
      if (pastThreshold && !state.crossedThreshold) {
        state.crossedThreshold = true;
        triggerHaptic("light");
      } else if (!pastThreshold && state.crossedThreshold) {
        state.crossedThreshold = false;
      }
      applySheetDragStyles(sheet, dy);
    },
    [sheetRef],
  );

  const finishDrag = useCallback(
    (event: ReactPointerEvent<HTMLElement>, cancelled: boolean) => {
      const state = dragRef.current;
      if (state === null || state.pointerId !== event.pointerId) return;
      dragRef.current = null;
      releasePointerSafely(event.currentTarget, event.pointerId);
      clearSheetDragStyles(sheetRef.current);

      if (cancelled || !state.dragging) return;
      const dy = event.clientY - state.startY;
      const fastFlick = state.velocityY >= DRAG_DISMISS_MIN_VELOCITY;
      if (fastFlick || dy >= DRAG_DISMISS_MIN_DY) {
        onCloseRef.current();
      }
    },
    [onCloseRef, sheetRef],
  );

  const onPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      finishDrag(event, false);
    },
    [finishDrag],
  );

  const onPointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      finishDrag(event, true);
    },
    [finishDrag],
  );

  return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel };
}

export function useComposerKeyboardSwipeDismiss(
  textareaRef: RefObject<HTMLTextAreaElement | null>,
  enabled: boolean,
): ComposerKeyboardSwipeHandlers {
  const startRef = useRef<KeyboardSwipeStart | null>(null);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (!enabled || event.pointerType === "mouse") return;
      if (typeof document === "undefined") return;
      const textarea = textareaRef.current;
      const keyboardOpen =
        document.documentElement.dataset["keyboardOpen"] === "true";
      const textareaFocused =
        textarea !== null && document.activeElement === textarea;
      if (!keyboardOpen && !textareaFocused) return;
      const startedOnTextarea = textarea !== null && event.target === textarea;
      startRef.current = {
        pointerId: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        startedOnTextarea,
        initialScrollTop: startedOnTextarea ? textarea.scrollTop : 0,
      };
    },
    [enabled, textareaRef],
  );

  const onPointerUp = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const start = startRef.current;
      if (start === null || start.pointerId !== event.pointerId) return;
      startRef.current = null;
      if (!enabled) return;

      const dy = event.clientY - start.y;
      const dx = Math.abs(event.clientX - start.x);
      if (dy < KEYBOARD_SWIPE_MIN_DY || dy <= dx * KEYBOARD_SWIPE_AXIS_RATIO) {
        return;
      }
      const textarea = textareaRef.current;
      if (
        start.startedOnTextarea &&
        (start.initialScrollTop > 0 || (textarea?.scrollTop ?? 0) > 0)
      ) {
        return;
      }
      textarea?.blur();
    },
    [enabled, textareaRef],
  );

  const onPointerCancel = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (startRef.current?.pointerId === event.pointerId) {
        startRef.current = null;
      }
    },
    [],
  );

  return { onPointerDown, onPointerUp, onPointerCancel };
}
