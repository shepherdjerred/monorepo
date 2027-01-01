import { useCallback, useId } from "react";

const SHOW_DELAY_MS = 170;
const WARM_WINDOW_MS = 350;
const HIDE_DELAY_MS = 85;
const VIEWPORT_MARGIN = 8;
const OFFSET_PX = 7;

function supportsNativePopover(): boolean {
  return (
    typeof HTMLElement !== "undefined" &&
    Object.hasOwn(HTMLElement.prototype, "popover")
  );
}

function resolvePopoverMode(): "hint" | "manual" {
  const probe = document.createElement("div");
  probe.setAttribute("popover", "hint");
  return probe.popover === "hint" ? "hint" : "manual";
}

function positionTooltip(trigger: HTMLElement, tip: HTMLElement): void {
  const tr = trigger.getBoundingClientRect();
  const tipRect = tip.getBoundingClientRect();
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const left = Math.max(
    VIEWPORT_MARGIN,
    Math.min(
      tr.left + tr.width / 2 - tipRect.width / 2,
      vw - tipRect.width - VIEWPORT_MARGIN,
    ),
  );
  const aboveTop = tr.top - tipRect.height - OFFSET_PX;
  const belowTop = tr.bottom + OFFSET_PX;
  const placeBelow =
    aboveTop < VIEWPORT_MARGIN &&
    belowTop + tipRect.height <= vh - VIEWPORT_MARGIN;
  const top = placeBelow ? belowTop : Math.max(VIEWPORT_MARGIN, aboveTop);
  tip.style.left = `${String(Math.round(left))}px`;
  tip.style.top = `${String(Math.round(top))}px`;
  tip.dataset["placement"] = placeBelow ? "bottom" : "top";
}

function findTooltipTrigger(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof Element)) return null;
  const el = target.closest<HTMLElement>("[data-iris-tooltip]");
  const text = el?.dataset["irisTooltip"]?.trim() ?? "";
  return text === "" ? null : el;
}

function syncDescribedBy(
  prevTrigger: HTMLElement | null,
  nextTrigger: HTMLElement | null,
  tipId: string,
): void {
  if (
    prevTrigger !== null &&
    prevTrigger !== nextTrigger &&
    prevTrigger.getAttribute("aria-describedby") === tipId
  ) {
    prevTrigger.removeAttribute("aria-describedby");
  }
  if (nextTrigger === null || nextTrigger.hasAttribute("aria-describedby")) {
    return;
  }
  const text = (nextTrigger.dataset["irisTooltip"] ?? "").trim();
  const ariaLabel = (nextTrigger.getAttribute("aria-label") ?? "").trim();
  if (text !== "" && text !== ariaLabel) {
    nextTrigger.setAttribute("aria-describedby", tipId);
  }
}

type TooltipController = {
  readonly showFor: (trigger: HTMLElement) => void;
  readonly scheduleShow: (trigger: HTMLElement) => void;
  readonly scheduleHide: () => void;
  readonly cancelHide: () => void;
  readonly hideNow: () => void;
  readonly getActive: () => HTMLElement | null;
  readonly isVisible: () => boolean;
};

function createTooltipController(
  tip: HTMLElement,
  tipId: string,
  hasPopover: boolean,
): TooltipController {
  let activeTrigger: HTMLElement | null = null;
  let showTimer: ReturnType<typeof setTimeout> | null = null;
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let lastClosedAt = 0;
  let visible = false;

  const cancelShow = () => {
    if (showTimer !== null) {
      clearTimeout(showTimer);
      showTimer = null;
    }
  };
  const cancelHide = () => {
    if (hideTimer !== null) {
      clearTimeout(hideTimer);
      hideTimer = null;
    }
  };

  const hideNow = () => {
    cancelShow();
    cancelHide();
    syncDescribedBy(activeTrigger, null, tipId);
    activeTrigger = null;
    if (!visible) return;
    visible = false;
    lastClosedAt = Date.now();
    if (hasPopover) {
      try {
        if (tip.matches(":popover-open")) tip.hidePopover();
      } catch (error: unknown) {
        console.warn("[iris] Could not hide tooltip popover:", error);
      }
    } else {
      tip.dataset["open"] = "false";
    }
  };

  const showFor = (trigger: HTMLElement) => {
    const text = trigger.dataset["irisTooltip"]?.trim() ?? "";
    if (text === "") {
      hideNow();
      return;
    }
    syncDescribedBy(activeTrigger, trigger, tipId);
    activeTrigger = trigger;
    tip.textContent = text;
    if (hasPopover) {
      try {
        if (!tip.matches(":popover-open")) tip.showPopover();
      } catch (error: unknown) {
        console.warn("[iris] Could not show tooltip popover:", error);
      }
    } else {
      tip.dataset["open"] = "true";
    }
    visible = true;
    positionTooltip(trigger, tip);
  };

  const scheduleShow = (trigger: HTMLElement) => {
    cancelShow();
    cancelHide();
    if (visible || Date.now() - lastClosedAt < WARM_WINDOW_MS) {
      showFor(trigger);
      return;
    }
    showTimer = setTimeout(() => {
      showTimer = null;
      if (trigger.isConnected) showFor(trigger);
    }, SHOW_DELAY_MS);
  };

  const scheduleHide = () => {
    cancelShow();
    cancelHide();
    hideTimer = setTimeout(() => {
      hideTimer = null;
      hideNow();
    }, HIDE_DELAY_MS);
  };

  return {
    showFor,
    scheduleShow,
    scheduleHide,
    cancelHide,
    hideNow,
    getActive: () => activeTrigger,
    isVisible: () => visible,
  };
}

function attachTooltipListeners(
  tip: HTMLElement,
  ctrl: TooltipController,
): () => void {
  const onPointerOver = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    if (event.target instanceof Node && tip.contains(event.target)) {
      ctrl.cancelHide();
      return;
    }
    const trigger = findTooltipTrigger(event.target);
    if (trigger === null) return;
    if (trigger !== ctrl.getActive() || !ctrl.isVisible()) {
      ctrl.scheduleShow(trigger);
    } else {
      ctrl.cancelHide();
    }
  };
  const onPointerOut = (event: PointerEvent) => {
    const related = event.relatedTarget;
    if (related instanceof Node && tip.contains(related)) return;
    const next = findTooltipTrigger(related);
    if (next !== null && next === ctrl.getActive()) return;
    ctrl.scheduleHide();
  };
  const onFocusIn = (event: FocusEvent) => {
    const trigger = findTooltipTrigger(event.target);
    if (trigger !== null) ctrl.showFor(trigger);
  };
  const onFocusOut = (event: FocusEvent) => {
    if (findTooltipTrigger(event.relatedTarget) === null) ctrl.hideNow();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") ctrl.hideNow();
  };
  const onDismiss = () => {
    ctrl.hideNow();
  };

  document.addEventListener("pointerover", onPointerOver, true);
  document.addEventListener("pointerout", onPointerOut, true);
  document.addEventListener("focusin", onFocusIn, true);
  document.addEventListener("focusout", onFocusOut, true);
  document.addEventListener("keydown", onKeyDown, true);
  document.addEventListener("pointerdown", onDismiss, true);
  document.addEventListener("scroll", onDismiss, true);

  return () => {
    ctrl.hideNow();
    document.removeEventListener("pointerover", onPointerOver, true);
    document.removeEventListener("pointerout", onPointerOut, true);
    document.removeEventListener("focusin", onFocusIn, true);
    document.removeEventListener("focusout", onFocusOut, true);
    document.removeEventListener("keydown", onKeyDown, true);
    document.removeEventListener("pointerdown", onDismiss, true);
    document.removeEventListener("scroll", onDismiss, true);
  };
}

export function IrisTooltipHost() {
  const tipId = `iris-tip-${useId()}`;
  const tipRef = useCallback(
    (tip: HTMLDivElement | null) => {
      if (tip === null) return;
      const hasPopover = supportsNativePopover();
      if (hasPopover) tip.setAttribute("popover", resolvePopoverMode());
      const ctrl = createTooltipController(tip, tipId, hasPopover);
      return attachTooltipListeners(tip, ctrl);
    },
    [tipId],
  );

  return (
    <div
      ref={tipRef}
      id={tipId}
      role="tooltip"
      className="iris-floating-tooltip"
      data-open="false"
    />
  );
}
