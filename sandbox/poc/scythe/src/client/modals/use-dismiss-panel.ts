import { useLayoutEffect, useRef } from "react";

/** Dismiss a nonmodal board panel without consuming the underlying board interaction. */
export function useDismissPanel<T extends HTMLElement = HTMLElement>(
  open: boolean,
  onDismiss: () => void,
  keepInteractive?: string,
) {
  const ref = useRef<T>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const outside = (target: EventTarget | null) =>
      target instanceof Element &&
      !target.closest("dialog[open], [data-inspection-chain]") &&
      (keepInteractive === undefined ||
        target.closest(keepInteractive) === null) &&
      ref.current?.contains(target) === false;
    let startedOutside = false;
    const down = (event: PointerEvent) => {
      startedOutside = event.button === 0 && outside(event.target);
    };
    const click = (event: MouseEvent) => {
      if (startedOutside && outside(event.target)) onDismiss();
      startedOutside = false;
    };
    const key = (event: KeyboardEvent) => {
      if (
        event.key === "Escape" &&
        !event.defaultPrevented &&
        !document.querySelector("dialog:modal")
      )
        onDismiss();
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("click", click, true);
    document.addEventListener("keydown", key);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("click", click, true);
      document.removeEventListener("keydown", key);
    };
  }, [open, onDismiss, keepInteractive]);
  return ref;
}
