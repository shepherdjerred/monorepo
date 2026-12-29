import { useCallback, useEffect, useRef, type RefObject } from "react";

const SHOW_DELAY_MS = 180;
const HIDE_DELAY_MS = 120;
const VIEWPORT_MARGIN_PX = 8;
const POPOVER_GAP_PX = 6;

export function supportsNativePopover(): boolean {
  return (
    typeof HTMLElement !== "undefined" &&
    typeof Reflect.get(HTMLElement.prototype, "showPopover") === "function"
  );
}

export function supportsInterestFor(): boolean {
  return (
    typeof HTMLButtonElement !== "undefined" &&
    "interestForElement" in HTMLButtonElement.prototype
  );
}

export function supportsAnchorPositioning(): boolean {
  return (
    typeof CSS !== "undefined" &&
    typeof CSS.supports === "function" &&
    CSS.supports("position-area: block-end")
  );
}

export function positionCardFallback(
  trigger: HTMLElement,
  card: HTMLElement,
): void {
  if (typeof window === "undefined" || supportsAnchorPositioning()) return;
  const triggerRect = trigger.getBoundingClientRect();
  const cardRect = card.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const cardWidth = cardRect.width > 0 ? cardRect.width : 280;
  const cardHeight = cardRect.height > 0 ? cardRect.height : 88;
  const spaceBelow =
    vh - triggerRect.bottom - POPOVER_GAP_PX - VIEWPORT_MARGIN_PX;
  const spaceAbove = triggerRect.top - POPOVER_GAP_PX - VIEWPORT_MARGIN_PX;
  const rawTop =
    spaceBelow >= cardHeight || spaceBelow >= spaceAbove
      ? triggerRect.bottom + POPOVER_GAP_PX
      : triggerRect.top - POPOVER_GAP_PX - cardHeight;
  const maxTop = Math.max(
    VIEWPORT_MARGIN_PX,
    vh - cardHeight - VIEWPORT_MARGIN_PX,
  );
  const maxLeft = Math.max(
    VIEWPORT_MARGIN_PX,
    vw - cardWidth - VIEWPORT_MARGIN_PX,
  );
  const top = Math.max(VIEWPORT_MARGIN_PX, Math.min(rawTop, maxTop));
  const left = Math.max(
    VIEWPORT_MARGIN_PX,
    Math.min(triggerRect.left, maxLeft),
  );

  card.style.position = "fixed";
  card.style.inset = "auto";
  card.style.margin = "0";
  card.style.top = `${String(Math.round(top))}px`;
  card.style.left = `${String(Math.round(left))}px`;
}

function invokeShowPopover(el: HTMLElement): boolean {
  const showFn: unknown = Reflect.get(el, "showPopover");
  if (typeof showFn !== "function") return false;
  try {
    if (!el.matches(":popover-open")) {
      Reflect.apply(showFn, el, []);
    }
    return true;
  } catch {
    return false;
  }
}

function invokeHidePopover(el: HTMLElement): void {
  const hideFn: unknown = Reflect.get(el, "hidePopover");
  if (typeof hideFn !== "function") return;
  try {
    if (el.matches(":popover-open")) {
      Reflect.apply(hideFn, el, []);
    }
  } catch {
    // Ignore when the popover is already closed or detached.
  }
}

export function useCitationCardPopover(
  triggerRef: RefObject<HTMLAnchorElement | null>,
  cardRef: RefObject<HTMLSpanElement | null>,
) {
  const showTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dismissCleanupRef = useRef<(() => void) | null>(null);

  const clearTimers = useCallback(() => {
    if (showTimerRef.current !== null) {
      clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
    if (hideTimerRef.current !== null) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const clearDismissListeners = useCallback(() => {
    dismissCleanupRef.current?.();
    dismissCleanupRef.current = null;
  }, []);

  const hideNow = useCallback(() => {
    clearTimers();
    clearDismissListeners();
    const card = cardRef.current;
    if (card !== null) {
      invokeHidePopover(card);
    }
  }, [cardRef, clearDismissListeners, clearTimers]);

  const cancelHide = useCallback(() => {
    if (hideTimerRef.current !== null) {
      clearTimeout(hideTimerRef.current);
      hideTimerRef.current = null;
    }
  }, []);

  const attachDismissListeners = useCallback(() => {
    if (dismissCleanupRef.current !== null) return;
    const onScroll = (event: Event) => {
      const card = cardRef.current;
      if (
        card !== null &&
        event.target instanceof Node &&
        card.contains(event.target)
      ) {
        return;
      }
      hideNow();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") hideNow();
    };
    if (typeof window !== "undefined") {
      window.addEventListener("scroll", onScroll, {
        capture: true,
        passive: true,
      });
    }
    if (typeof document !== "undefined") {
      document.addEventListener("keydown", onKeyDown);
    }
    dismissCleanupRef.current = () => {
      if (typeof window !== "undefined") {
        window.removeEventListener("scroll", onScroll, true);
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("keydown", onKeyDown);
      }
    };
  }, [cardRef, hideNow]);

  const syncOpenState = useCallback(() => {
    const trigger = triggerRef.current;
    const card = cardRef.current;
    if (trigger !== null && card !== null) {
      positionCardFallback(trigger, card);
    }
    attachDismissListeners();
  }, [attachDismissListeners, cardRef, triggerRef]);

  const openNow = useCallback(() => {
    const card = cardRef.current;
    if (card === null || !invokeShowPopover(card)) return;
    syncOpenState();
  }, [cardRef, syncOpenState]);

  const scheduleShow = useCallback(() => {
    cancelHide();
    if (showTimerRef.current !== null) return;
    showTimerRef.current = setTimeout(() => {
      showTimerRef.current = null;
      openNow();
    }, SHOW_DELAY_MS);
  }, [cancelHide, openNow]);

  const scheduleHide = useCallback(() => {
    if (showTimerRef.current !== null) {
      clearTimeout(showTimerRef.current);
      showTimerRef.current = null;
    }
    if (hideTimerRef.current !== null) return;
    hideTimerRef.current = setTimeout(() => {
      hideTimerRef.current = null;
      hideNow();
    }, HIDE_DELAY_MS);
  }, [hideNow]);

  useEffect(() => {
    const card = cardRef.current;
    if (card !== null) {
      const onToggle = (event: Event) => {
        const newState: unknown = Reflect.get(event, "newState");
        const isOpen =
          typeof newState === "string"
            ? newState === "open"
            : card.matches(":popover-open");
        if (isOpen) {
          syncOpenState();
        } else {
          clearDismissListeners();
        }
      };
      card.addEventListener("toggle", onToggle);
      return () => {
        card.removeEventListener("toggle", onToggle);
        hideNow();
      };
    }
    return hideNow;
  }, [cardRef, clearDismissListeners, hideNow, syncOpenState]);

  return { scheduleShow, cancelHide, scheduleHide, hideNow };
}
