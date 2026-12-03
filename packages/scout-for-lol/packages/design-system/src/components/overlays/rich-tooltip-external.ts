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
 * Mirrors whether the layer is open onto a page-rendered trigger as
 * `data-open`. These triggers carry no `aria-haspopup`, `aria-expanded` or
 * `aria-controls`: the page rendered them as links, list items and icons, which
 * do not take those states, and the attributes would come and go as the one
 * delegated tooltip moves between elements.
 */
export function useTriggerOpenMark(
  element: HTMLElement | undefined,
  open: boolean,
): void {
  useEffect(() => {
    element?.toggleAttribute("data-open", open);
    return () => {
      element?.toggleAttribute("data-open", false);
    };
  }, [element, open]);
}
