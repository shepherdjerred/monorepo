import { useCallback, useEffect, useRef, type ReactNode } from "react";

const CLOSE_FALLBACK_MS = 420;
const EDGE_SWIPE_MIN_DX = 32;
const EDGE_SWIPE_MAX_START_X = 28;

type DrawerState = {
  settledOpen: boolean;
  closing: boolean;
  closeTimer: ReturnType<typeof setTimeout> | null;
};

function supportsCss(property: string, value?: string): boolean {
  if (typeof CSS === "undefined" || typeof CSS.supports !== "function")
    return false;
  return value === undefined
    ? CSS.supports(property)
    : CSS.supports(property, value);
}

function clearDrawerTimer(state: DrawerState): void {
  if (state.closeTimer === null) return;
  globalThis.clearTimeout(state.closeTimer);
  state.closeTimer = null;
}

function openDrawerScroller(
  dialog: HTMLDialogElement,
  scroller: HTMLDivElement,
  sheet: HTMLDivElement,
): (() => void) | undefined {
  dialog.showModal();
  sheet.focus({ preventScroll: true });
  if (supportsCss("scroll-initial-target", "nearest")) {
    scroller.scrollTo({ left: 0, behavior: "auto" });
    return undefined;
  }
  scroller.scrollTo({ left: scroller.offsetWidth, behavior: "instant" });
  let cancelled = false;
  let frame2 = 0;
  const frame1 = requestAnimationFrame(() => {
    frame2 = requestAnimationFrame(() => {
      if (!cancelled && dialog.open) {
        scroller.scrollTo({ left: 0, behavior: "auto" });
      }
    });
  });
  return () => {
    cancelled = true;
    cancelAnimationFrame(frame1);
    cancelAnimationFrame(frame2);
  };
}

function usesNativeBackdropTimeline(): boolean {
  return (
    supportsCss("animation-timeline: scroll()") &&
    supportsCss("scroll-initial-target", "nearest")
  );
}

function attachBackdropFallback(
  dialog: HTMLDialogElement,
  scroller: HTMLDivElement,
  sheet: HTMLDivElement,
  signal: AbortSignal,
): void {
  if (usesNativeBackdropTimeline()) return;
  const sync = () => {
    const width = sheet.offsetWidth;
    if (width <= 0) return;
    const raw = 1 - scroller.scrollLeft / width;
    const ratio = Math.max(0, Math.min(1, raw));
    dialog.style.setProperty("--drawer-backdrop", String(ratio));
  };
  sync();
  scroller.addEventListener("scroll", sync, { passive: true, signal });
}

function attachDrawerObserver(
  dialog: HTMLDialogElement,
  sheet: HTMLDivElement,
  state: DrawerState,
  onDismiss: () => void,
): (() => void) | undefined {
  if (typeof IntersectionObserver !== "function") return undefined;
  const minVisible = Math.min(0.05, 1 / Math.max(320, globalThis.innerWidth));
  const observer = new IntersectionObserver(
    (entries) => {
      const entry = entries.at(-1);
      if (entry === undefined) return;
      if (entry.intersectionRatio >= 0.98) {
        state.settledOpen = true;
        if (!usesNativeBackdropTimeline()) {
          dialog.style.setProperty("--drawer-backdrop", "1");
        }
        return;
      }
      const canClose = state.settledOpen || state.closing;
      if (canClose && entry.intersectionRatio < minVisible) onDismiss();
    },
    { root: dialog, threshold: [minVisible, 1] },
  );
  observer.observe(sheet);
  return () => {
    observer.disconnect();
  };
}

export function MobileDrawer(props: {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly children: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const scrollerRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const stateRef = useRef<DrawerState>({
    settledOpen: false,
    closing: false,
    closeTimer: null,
  });
  const onCloseRef = useRef(props.onClose);

  useEffect(() => {
    onCloseRef.current = props.onClose;
  }, [props.onClose]);

  const slideClosed = useCallback(() => {
    const dialog = dialogRef.current;
    const scroller = scrollerRef.current;
    const sheet = sheetRef.current;
    if (dialog === null || !dialog.open) return;
    if (scroller === null || sheet === null) return;
    const state = stateRef.current;
    state.closing = true;
    scroller.scrollTo({ left: scroller.offsetWidth, behavior: "auto" });
    clearDrawerTimer(state);
    state.closeTimer = globalThis.setTimeout(() => {
      state.closeTimer = null;
      const offscreen = scroller.scrollLeft >= sheet.offsetWidth - 4;
      if (offscreen && state.closing && dialog.open) {
        state.settledOpen = false;
        state.closing = false;
        dialog.close();
      }
    }, CLOSE_FALLBACK_MS);
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    const scroller = scrollerRef.current;
    const sheet = sheetRef.current;
    if (dialog === null || scroller === null || sheet === null) return;
    if (!props.open) {
      if (dialog.open) slideClosed();
      return;
    }
    const state = stateRef.current;
    clearDrawerTimer(state);
    state.closing = false;
    if (dialog.open) {
      scroller.scrollTo({ left: 0, behavior: "auto" });
      return;
    }
    state.settledOpen = false;
    return openDrawerScroller(dialog, scroller, sheet);
  }, [props.open, slideClosed]);

  useEffect(() => {
    const dialog = dialogRef.current;
    const scroller = scrollerRef.current;
    const sheet = sheetRef.current;
    const state = stateRef.current;
    if (dialog === null || scroller === null || sheet === null) return;
    const ac = new AbortController();
    const { signal } = ac;
    const dismiss = () => {
      state.settledOpen = false;
      state.closing = false;
      clearDrawerTimer(state);
      if (dialog.open) dialog.close();
      onCloseRef.current();
    };
    const onClick = (e: MouseEvent) => {
      if (e.target instanceof Node && !sheet.contains(e.target)) slideClosed();
    };
    const onCancel = (e: Event) => {
      if (!e.cancelable) return;
      e.preventDefault();
      slideClosed();
    };
    const onClose = () => {
      dialog.returnValue = "";
      dismiss();
    };
    attachBackdropFallback(dialog, scroller, sheet, signal);
    const detach = attachDrawerObserver(dialog, sheet, state, dismiss);
    dialog.addEventListener("click", onClick, { signal });
    dialog.addEventListener("cancel", onCancel, { signal });
    dialog.addEventListener("close", onClose, { signal });
    return () => {
      clearDrawerTimer(state);
      ac.abort();
      detach?.();
    };
  }, [slideClosed]);

  return (
    <dialog
      id="iris-mobile-drawer"
      ref={dialogRef}
      className="iris-mobile-drawer"
      aria-label="Navigation drawer"
    >
      <div ref={scrollerRef} className="iris-mobile-drawer-scroller">
        <div ref={sheetRef} tabIndex={-1} className="iris-mobile-drawer-sheet">
          {props.children}
        </div>
      </div>
    </dialog>
  );
}

export function MobileDrawerEdgeSwipe(props: {
  readonly enabled: boolean;
  readonly onOpen: () => void;
}) {
  const gestureRef = useRef<{ id: number; x: number; y: number } | null>(null);
  if (!props.enabled) return null;
  return (
    <div
      className="iris-drawer-edge-zone"
      aria-hidden="true"
      onPointerDown={(e) => {
        if (e.pointerType !== "touch" || e.clientX > EDGE_SWIPE_MAX_START_X)
          return;
        gestureRef.current = { id: e.pointerId, x: e.clientX, y: e.clientY };
      }}
      onPointerUp={(e) => {
        const start = gestureRef.current;
        gestureRef.current = null;
        if (start === null || start.id !== e.pointerId) return;
        const dx = e.clientX - start.x;
        const dy = Math.abs(e.clientY - start.y);
        if (dx >= EDGE_SWIPE_MIN_DX && dx > dy * 1.4) props.onOpen();
      }}
      onPointerCancel={() => {
        gestureRef.current = null;
      }}
    />
  );
}
