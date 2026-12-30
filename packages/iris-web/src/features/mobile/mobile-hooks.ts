import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import {
  closeAnimatedDialog,
  useDialogLightDismiss,
} from "#src/features/shell/menu-hooks.tsx";
import { useLatestRef } from "#src/sync/use-latest-ref.ts";

const getFalse = () => false;
const noopUnsubscribe = () => {
  /* no-op when matchMedia is unavailable */
};

export function useModalDialogSync(
  dialogRef: RefObject<HTMLDialogElement | null>,
  open: boolean,
): void {
  useDialogLightDismiss(dialogRef, open);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    if (open && !dialog.open) {
      delete dialog.dataset["closing"];
      dialog.showModal();
    } else if (!open && dialog.open) {
      closeAnimatedDialog(dialog);
    }
  }, [dialogRef, open]);
}

function readMediaQuery(query: string): boolean {
  if (typeof globalThis.matchMedia !== "function") return false;
  return globalThis.matchMedia(query).matches;
}

export function useMediaQuery(query: string): boolean {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (typeof globalThis.matchMedia !== "function") return noopUnsubscribe;
      const media = globalThis.matchMedia(query);
      media.addEventListener("change", onStoreChange);
      return () => {
        media.removeEventListener("change", onStoreChange);
      };
    },
    [query],
  );
  const getSnapshot = useCallback(() => readMediaQuery(query), [query]);
  return useSyncExternalStore(subscribe, getSnapshot, getFalse);
}

export function useIsMobileViewport(): boolean {
  return useMediaQuery("(max-width: 640px)");
}

export function useIsCompactViewport(): boolean {
  return useMediaQuery("(max-width: 820px)");
}

export function useIsCoarsePointer(): boolean {
  return useMediaQuery("(pointer: coarse)");
}

const KEYBOARD_STATE_EVENT = "iris:keyboard-state";

function readKeyboardOpenDataset(): boolean {
  if (typeof document === "undefined") return false;
  return document.documentElement.dataset["keyboardOpen"] === "true";
}

function subscribeKeyboardOpen(onStoreChange: () => void): () => void {
  globalThis.addEventListener(KEYBOARD_STATE_EVENT, onStoreChange);
  return () => {
    globalThis.removeEventListener(KEYBOARD_STATE_EVENT, onStoreChange);
  };
}

export function useVisualViewportCssVar(): void {
  useEffect(() => {
    const vv = globalThis.visualViewport;
    if (vv === null) return;
    const root = document.documentElement;
    let rafId = 0;
    let settleTimer: ReturnType<typeof setTimeout> | null = null;
    let prevOpen: boolean | null = null;
    let landscape = globalThis.innerWidth > globalThis.innerHeight;
    let maxHeight = Math.max(globalThis.innerHeight, Math.round(vv.height));

    const sync = () => {
      rafId = 0;
      const height = Math.round(vv.height);
      if (height < 160) return;
      const nowLandscape = globalThis.innerWidth > globalThis.innerHeight;
      if (nowLandscape !== landscape) {
        landscape = nowLandscape;
        maxHeight = Math.max(globalThis.innerHeight, height);
      } else if (height > maxHeight) {
        maxHeight = height;
      }
      root.style.setProperty("--iris-vvh", `${String(height)}px`);
      root.style.setProperty(
        "--iris-vv-top",
        `${String(Math.max(0, Math.round(vv.offsetTop)))}px`,
      );
      const isMobileViewport = globalThis.matchMedia(
        "(pointer: coarse), (max-width: 820px)",
      ).matches;
      const keyboardLikelyOpen =
        isMobileViewport &&
        (globalThis.innerHeight - height > 110 || maxHeight - height > 110);
      root.dataset["keyboardOpen"] = keyboardLikelyOpen ? "true" : "false";
      if (prevOpen !== keyboardLikelyOpen) {
        const wasOpen = prevOpen === true;
        prevOpen = keyboardLikelyOpen;
        if (wasOpen && !keyboardLikelyOpen) globalThis.scrollTo(0, 0);
        globalThis.dispatchEvent(
          new CustomEvent(KEYBOARD_STATE_EVENT, {
            detail: { open: keyboardLikelyOpen },
          }),
        );
      }
    };

    const scheduleSync = () => {
      if (rafId === 0) rafId = requestAnimationFrame(sync);
    };
    const onFocusChange = (event: FocusEvent) => {
      if (!(
        event.target instanceof HTMLTextAreaElement ||
        event.target instanceof HTMLInputElement
      )) {
        return;
      }
      scheduleSync();
      if (settleTimer !== null) clearTimeout(settleTimer);
      settleTimer = setTimeout(scheduleSync, 140);
    };

    sync();
    vv.addEventListener("resize", scheduleSync);
    vv.addEventListener("scroll", scheduleSync);
    document.addEventListener("focusin", onFocusChange);
    document.addEventListener("focusout", onFocusChange);
    return () => {
      cancelAnimationFrame(rafId);
      if (settleTimer !== null) clearTimeout(settleTimer);
      vv.removeEventListener("resize", scheduleSync);
      vv.removeEventListener("scroll", scheduleSync);
      document.removeEventListener("focusin", onFocusChange);
      document.removeEventListener("focusout", onFocusChange);
      root.style.removeProperty("--iris-vvh");
      root.style.removeProperty("--iris-vv-top");
      delete root.dataset["keyboardOpen"];
    };
  }, []);
}

export function useKeyboardOpen(): boolean {
  return useSyncExternalStore(
    subscribeKeyboardOpen,
    readKeyboardOpenDataset,
    getFalse,
  );
}

export function useMobileComposerExpanded(opts: {
  readonly isMobile: boolean;
  readonly hasContent: boolean;
  readonly isStreaming: boolean;
  readonly voiceActive: boolean;
  readonly hasAttachments: boolean;
  readonly hasPasteChips: boolean;
  readonly hasQuote: boolean;
}): {
  readonly expanded: boolean;
  readonly onFocus: () => void;
  readonly onBlur: () => void;
} {
  const [focused, setFocused] = useState(false);
  const keyboardOpen = useKeyboardOpen();
  const onFocus = useCallback(() => {
    setFocused(true);
  }, []);
  const onBlur = useCallback(() => {
    setFocused(false);
  }, []);
  const expanded =
    !opts.isMobile ||
    focused ||
    keyboardOpen ||
    opts.hasContent ||
    opts.isStreaming ||
    opts.voiceActive ||
    opts.hasAttachments ||
    opts.hasPasteChips ||
    opts.hasQuote;
  return { expanded, onFocus, onBlur };
}

const LONG_PRESS_MS = 500;
const LONG_PRESS_MOVE_PX = 10;

export function useLongPress(
  onLongPress: () => void,
  disabled = false,
): {
  readonly onPointerDown: (event: React.PointerEvent<HTMLElement>) => void;
  readonly onPointerMove: (event: React.PointerEvent<HTMLElement>) => void;
  readonly onPointerUp: () => void;
  readonly onPointerCancel: () => void;
  readonly onKeyDown: () => void;
  readonly onContextMenu: (event: React.MouseEvent<HTMLElement>) => void;
  readonly consumeSuppressedClick: () => boolean;
} {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startRef = useRef<{ readonly x: number; readonly y: number } | null>(
    null,
  );
  const suppressClickRef = useRef(false);
  const onLongPressRef = useLatestRef(onLongPress);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) clearTimeout(timerRef.current);
    timerRef.current = null;
    startRef.current = null;
  }, []);

  useEffect(() => clearTimer, [clearTimer]);

  const onPointerDown = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      suppressClickRef.current = false;
      if (disabled || event.pointerType === "mouse") return;
      clearTimer();
      startRef.current = { x: event.clientX, y: event.clientY };
      timerRef.current = setTimeout(() => {
        clearTimer();
        suppressClickRef.current = true;
        onLongPressRef.current();
      }, LONG_PRESS_MS);
    },
    [clearTimer, disabled, onLongPressRef],
  );

  const onPointerMove = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      const start = startRef.current;
      if (start === null) return;
      if (
        Math.hypot(event.clientX - start.x, event.clientY - start.y) >
        LONG_PRESS_MOVE_PX
      ) {
        clearTimer();
      }
    },
    [clearTimer],
  );

  const onKeyDown = useCallback(() => {
    suppressClickRef.current = false;
  }, []);

  const onContextMenu = useCallback((event: React.MouseEvent<HTMLElement>) => {
    if (suppressClickRef.current) event.preventDefault();
  }, []);

  const consumeSuppressedClick = useCallback(() => {
    if (!suppressClickRef.current) return false;
    suppressClickRef.current = false;
    return true;
  }, []);

  return {
    onPointerDown,
    onPointerMove,
    onPointerUp: clearTimer,
    onPointerCancel: clearTimer,
    onKeyDown,
    onContextMenu,
    consumeSuppressedClick,
  };
}

export function canNativeShare(): boolean {
  return (
    typeof navigator !== "undefined" &&
    typeof Reflect.get(navigator, "share") === "function"
  );
}

export async function nativeShare(data: {
  readonly title?: string;
  readonly text?: string;
  readonly url?: string;
}): Promise<void> {
  if (!canNativeShare()) return;
  const shareFn: unknown = Reflect.get(navigator, "share");
  if (typeof shareFn !== "function") return;
  try {
    await Promise.resolve(Reflect.apply(shareFn, navigator, [data]));
  } catch (error: unknown) {
    if (error instanceof DOMException && error.name === "AbortError") return;
    if (error instanceof Error && error.name === "AbortError") return;
  }
}
