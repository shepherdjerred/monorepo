import { useEffect, type RefObject } from "react";

/** The part of an event the trigger rules read, which React and DOM events share. */
export type PointerLike = { pointerType: string };
export type KeyLike = {
  key: string;
  altKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  preventDefault: () => void;
};

/** A tooltip trigger's behaviour, independent of who rendered the element. */
export type TriggerRules = {
  pointerEnter: (event: PointerLike) => void;
  pointerLeave: (event: PointerLike) => void;
  pointerDown: (event: PointerLike) => void;
  click: (event: { preventDefault: () => void }) => void;
  focus: (element: Element) => void;
  blur: () => void;
  keyDown: (event: KeyLike, element: Element) => void;
};

/** What a keyboard activates as a click itself, with no help from the tooltip. */
const NATIVELY_ACTIVATED = "a[href], button, summary, input, select, textarea";

/**
 * Whether Enter or Space on this trigger already produces a click, so a rule
 * for the click covers the keyboard and a key rule would open the layer twice.
 */
export function isNativelyActivated(element: Element): boolean {
  return element.matches(NATIVELY_ACTIVATED);
}

/**
 * Whether a key press on a trigger should open its bottom sheet. A page-
 * rendered span or list item with a tabindex gets no click from Enter or
 * Space, so without this a keyboard cannot open the sheet a tap opens.
 */
export function opensSheet(
  event: KeyLike,
  nativelyActivated: boolean,
): boolean {
  if (event.altKey || event.ctrlKey || event.metaKey) return false;
  if (nativelyActivated) return false;
  return event.key === "Enter" || event.key === " ";
}

/**
 * Wires a page-rendered element as the trigger: the same rules a rendered
 * trigger gets through its props, attached as DOM listeners and removed again
 * on unmount. Does nothing when there is no external element.
 */
export function useTriggerListeners(
  element: HTMLElement | undefined,
  triggerRef: RefObject<HTMLElement | null>,
  rules: Partial<TriggerRules>,
): void {
  useEffect(() => {
    const abort = new AbortController();
    if (element !== undefined) {
      triggerRef.current = element;
      const options = { signal: abort.signal };
      element.addEventListener(
        "pointerenter",
        (event) => {
          rules.pointerEnter?.(event);
        },
        options,
      );
      element.addEventListener(
        "pointerleave",
        (event) => {
          rules.pointerLeave?.(event);
        },
        options,
      );
      element.addEventListener(
        "pointerdown",
        (event) => {
          rules.pointerDown?.(event);
        },
        options,
      );
      element.addEventListener(
        "click",
        (event) => {
          rules.click?.(event);
        },
        options,
      );
      element.addEventListener(
        "focus",
        () => {
          rules.focus?.(element);
        },
        options,
      );
      element.addEventListener(
        "blur",
        () => {
          rules.blur?.();
        },
        options,
      );
      element.addEventListener(
        "keydown",
        (event) => {
          rules.keyDown?.(event, element);
        },
        options,
      );
    }
    return () => {
      abort.abort();
      if (element !== undefined) triggerRef.current = null;
    };
  }, [element, triggerRef, rules]);
}

/**
 * Mirrors the popup state onto a page-rendered trigger's ARIA attributes, as a
 * rendered trigger carries them: it has a dialog popup, says whether it is
 * open and, while open, which layer it controls. The one delegated tooltip
 * moves between elements, so these come and go with the element that holds it.
 */
export function useTriggerAria(
  element: HTMLElement | undefined,
  state: { open: boolean; contentId: string | undefined },
): void {
  const { open, contentId } = state;
  useEffect(() => {
    if (element !== undefined) {
      element.setAttribute("aria-haspopup", "dialog");
      element.setAttribute("aria-expanded", String(open));
      element.toggleAttribute("data-open", open);
      if (open && contentId !== undefined) {
        element.setAttribute("aria-controls", contentId);
      } else {
        element.removeAttribute("aria-controls");
      }
    }
    return () => {
      element?.removeAttribute("aria-haspopup");
      element?.removeAttribute("aria-expanded");
      element?.toggleAttribute("data-open", false);
      element?.removeAttribute("aria-controls");
    };
  }, [element, open, contentId]);
}
