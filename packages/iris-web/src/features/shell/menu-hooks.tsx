import { useEffect, useRef, type RefObject } from "react";
import { useLatestRef } from "#src/sync/use-latest-ref.ts";

export function getEnabledMenuItems(group: HTMLElement): HTMLButtonElement[] {
  return [...group.querySelectorAll("button")].filter(
    (btn) => !btn.disabled && btn.getAttribute("aria-disabled") !== "true",
  );
}

/** Original geometric Iris lens/aperture emblem. */
export function IrisMark({ size = 20 }: { readonly size?: number }) {
  return (
    <svg
      className="iris-brand-mark"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
    >
      <path
        d="M2.5 12C5.2 7.2 8.4 5 12 5s6.8 2.2 9.5 7c-2.7 4.8-5.9 7-9.5 7s-6.8-2.2-9.5-7Z"
        stroke="currentColor"
        strokeWidth="1.75"
        strokeLinejoin="round"
      />
      <circle
        cx="12"
        cy="12"
        r="3.4"
        stroke="currentColor"
        strokeWidth="1.75"
      />
      <circle cx="12" cy="12" r="1.2" fill="currentColor" />
    </svg>
  );
}

export const DIALOG_LIGHT_DISMISS_ATTRS: Readonly<Record<string, string>> = {
  closedby: "any",
};

export function commandCloseAttrs(
  dialogId: string,
): Readonly<Record<string, string>> {
  if (
    typeof HTMLButtonElement !== "undefined" &&
    "commandForElement" in HTMLButtonElement.prototype
  ) {
    return { commandfor: dialogId, command: "close" };
  }
  return {};
}

function isExplicitDialogFocusTarget(dialog: HTMLDialogElement): boolean {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || !dialog.contains(active)) {
    return false;
  }
  if (
    active instanceof HTMLInputElement ||
    active instanceof HTMLTextAreaElement ||
    active.hasAttribute("autofocus")
  ) {
    return true;
  }
  return active.closest(".iris-dialog-footer") !== null;
}

export function focusDialogContainer(dialog: HTMLDialogElement): void {
  const target =
    dialog.querySelector<HTMLElement>("[data-dialog-focus]") ??
    dialog.querySelector<HTMLElement>(".iris-dialog-title") ??
    dialog.querySelector<HTMLElement>(".iris-sheet-title") ??
    dialog.querySelector<HTMLElement>(".iris-dialog-inner");
  if (target === null) return;
  if (!target.hasAttribute("tabindex") && target.tabIndex < 0) {
    target.tabIndex = -1;
  }
  target.focus({ preventScroll: true });
}

function isPointerOutsideDialog(
  event: PointerEvent,
  dialog: HTMLDialogElement,
): boolean {
  const rect = dialog.getBoundingClientRect();
  return (
    event.clientX < rect.left ||
    event.clientX > rect.right ||
    event.clientY < rect.top ||
    event.clientY > rect.bottom
  );
}

let cachedDisplayTransition: boolean | undefined;

function canTransitionDisplay(): boolean {
  if (cachedDisplayTransition !== undefined) return cachedDisplayTransition;
  if (
    typeof document === "undefined" ||
    typeof CSS === "undefined" ||
    !CSS.supports("transition-behavior", "allow-discrete")
  ) {
    return false;
  }
  const probe = document.createElement("div");
  probe.style.cssText =
    "transition: display 1s allow-discrete !important; display: block;";
  document.body.append(probe);
  const initialDisplay = getComputedStyle(probe).display;
  probe.style.display = "none";
  cachedDisplayTransition =
    initialDisplay === "block" && getComputedStyle(probe).display === "block";
  probe.remove();
  return cachedDisplayTransition;
}

function supportsTopLayerExit(): boolean {
  return (
    typeof CSS !== "undefined" &&
    CSS.supports("overlay", "auto") &&
    canTransitionDisplay()
  );
}

function prefersReducedMotion(): boolean {
  return (
    typeof globalThis.matchMedia === "function" &&
    globalThis.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

async function finishAnimatedClose(
  el: HTMLElement,
  animations: readonly Animation[],
  complete: () => void,
): Promise<void> {
  await Promise.race([
    Promise.allSettled(animations.map((a) => a.finished)),
    new Promise((resolve) => {
      setTimeout(resolve, 360);
    }),
  ]);
  if (!Object.hasOwn(el.dataset, "closing")) return;
  delete el.dataset["closing"];
  complete();
}

export function closeAnimatedDialog(dialog: HTMLDialogElement | null): void {
  if (dialog === null || !dialog.open) return;
  if (prefersReducedMotion() || supportsTopLayerExit()) {
    dialog.close();
    return;
  }
  if (Object.hasOwn(dialog.dataset, "closing")) return;
  dialog.dataset["closing"] = "";
  const animations = dialog.getAnimations({ subtree: true });
  if (animations.length === 0) {
    delete dialog.dataset["closing"];
    dialog.close();
    return;
  }
  void finishAnimatedClose(dialog, animations, () => {
    if (dialog.open) dialog.close();
  });
}

export function closeAnimatedPopover(popover: HTMLElement | null): void {
  if (popover === null || !popover.matches(":popover-open")) return;
  if (prefersReducedMotion() || supportsTopLayerExit()) {
    popover.hidePopover();
    return;
  }
  if (Object.hasOwn(popover.dataset, "closing")) return;
  popover.dataset["closing"] = "";
  const animations = popover.getAnimations({ subtree: true });
  if (animations.length === 0) {
    delete popover.dataset["closing"];
    popover.hidePopover();
    return;
  }
  void finishAnimatedClose(popover, animations, () => {
    if (popover.matches(":popover-open")) popover.hidePopover();
  });
}

/**
 * Animated Esc/light-dismiss handling for `<dialog>` across browsers, including
 * fallback backdrop dismiss when native `closedby="any"` is unavailable.
 */
export function useDialogLightDismiss(
  dialogRef: RefObject<HTMLDialogElement | null>,
  open: boolean,
  onDismiss?: () => void,
): void {
  const wasOpenRef = useRef(false);
  const onDismissRef = useLatestRef(onDismiss);

  useEffect(() => {
    const justOpened = open && !wasOpenRef.current;
    wasOpenRef.current = open;
    const dialog = dialogRef.current;
    if (dialog === null || !open) return;

    let cancelled = false;
    if (justOpened) {
      queueMicrotask(() => {
        if (cancelled || !dialog.open) return;
        if (isExplicitDialogFocusTarget(dialog)) return;
        focusDialogContainer(dialog);
      });
    }

    const dismiss = () => {
      const customDismiss = onDismissRef.current;
      if (customDismiss === undefined) closeAnimatedDialog(dialog);
      else customDismiss();
    };

    const onCancel = (event: Event) => {
      event.preventDefault();
      dismiss();
    };
    const onClose = () => {
      delete dialog.dataset["closing"];
    };
    dialog.addEventListener("cancel", onCancel);
    dialog.addEventListener("close", onClose);

    if ("closedBy" in HTMLDialogElement.prototype) {
      return () => {
        cancelled = true;
        dialog.removeEventListener("cancel", onCancel);
        dialog.removeEventListener("close", onClose);
      };
    }

    let pressedOutside = false;
    const onPointerDown = (event: PointerEvent) => {
      pressedOutside = isPointerOutsideDialog(event, dialog);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (pressedOutside && isPointerOutsideDialog(event, dialog)) {
        dismiss();
      }
      pressedOutside = false;
    };

    dialog.addEventListener("pointerdown", onPointerDown);
    dialog.addEventListener("pointerup", onPointerUp);
    return () => {
      cancelled = true;
      dialog.removeEventListener("cancel", onCancel);
      dialog.removeEventListener("close", onClose);
      dialog.removeEventListener("pointerdown", onPointerDown);
      dialog.removeEventListener("pointerup", onPointerUp);
    };
  }, [dialogRef, onDismissRef, open]);
}

export function useMenuKeyboardAndToggle(options: {
  readonly popoverRef: RefObject<HTMLDivElement | null>;
  readonly groupRef: RefObject<HTMLDivElement | null>;
  readonly enterOnOpenRef: RefObject<boolean>;
  readonly onOpenChange: (open: boolean) => void;
  readonly onFallbackPosition?: () => void;
}): void {
  const {
    popoverRef,
    groupRef,
    enterOnOpenRef,
    onOpenChange,
    onFallbackPosition,
  } = options;

  useEffect(() => {
    const popover = popoverRef.current;
    const group = groupRef.current;
    if (popover === null || group === null) return;

    const hasFocusGroup = "focusGroup" in HTMLElement.prototype;
    if (!hasFocusGroup) {
      group.setAttribute("role", "menu");
      for (const btn of group.querySelectorAll("button:not([role])")) {
        btn.setAttribute("role", "menuitem");
      }
    }

    const onToggle = (event: Event) => {
      const nextOpen =
        "newState" in event
          ? event.newState === "open"
          : popover.matches(":popover-open");
      onOpenChange(nextOpen);
      if (nextOpen) {
        delete popover.dataset["closing"];
        onFallbackPosition?.();
        if (enterOnOpenRef.current) {
          enterOnOpenRef.current = false;
          getEnabledMenuItems(group)[0]?.focus({ preventScroll: true });
        }
      } else {
        delete popover.dataset["closing"];
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Tab") {
        closeAnimatedPopover(popover);
        return;
      }
      if (
        hasFocusGroup ||
        !["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)
      ) {
        return;
      }
      const items = getEnabledMenuItems(group);
      const active = document.activeElement;
      const current =
        active instanceof HTMLButtonElement ? items.indexOf(active) : -1;
      if (current === -1) return;
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? items.length - 1
            : (current + (event.key === "ArrowUp" ? -1 : 1) + items.length) %
              items.length;
      event.preventDefault();
      items[next]?.focus({ preventScroll: true });
    };

    popover.addEventListener("toggle", onToggle);
    group.addEventListener("keydown", onKeyDown);
    return () => {
      popover.removeEventListener("toggle", onToggle);
      group.removeEventListener("keydown", onKeyDown);
    };
  }, [popoverRef, groupRef, enterOnOpenRef, onOpenChange, onFallbackPosition]);
}
