import { useLayoutEffect, useRef, type RefObject } from "react";
import type { InspectionLevel } from "./inspection.tsx";

/** A locked branch stays open while crossing from its source into any of its panels. */
export function useInspectionDeparture(
  chainId: string,
  root: InspectionLevel | undefined,
  input: RefObject<{ keyboard: boolean }>,
  close: () => void,
) {
  const project = useRef<((anchor: Element | null) => void) | null>(null);
  useLayoutEffect(() => {
    if (!root) return;
    let grace: ReturnType<typeof setTimeout> | undefined;
    const stay = () => {
      clearTimeout(grace);
      grace = undefined;
    };
    const within = (target: EventTarget | null) =>
      target instanceof Element &&
      (root.anchor?.contains(target) === true ||
        target.closest<HTMLElement>("[data-inspection-chain]")?.dataset[
          "inspectionChain"
        ] === chainId);
    const leave = () => {
      if (grace !== undefined || !root.cursor) return;
      if (input.current.keyboard && within(document.activeElement)) return;
      grace = setTimeout(close, 280);
    };
    const crossing = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const to =
        event.type === "pointerout" ? event.relatedTarget : event.target;
      if (within(to)) stay();
      else leave();
    };
    const focus = (event: FocusEvent) => {
      if (within(event.target)) stay();
      else close();
    };
    // Canvas hit testing supplies a logical territory, even though the DOM target stays the canvas.
    project.current = (anchor) => {
      if (anchor === root.anchor) stay();
      else leave();
    };
    document.addEventListener("pointerout", crossing, true);
    document.addEventListener("pointerover", crossing, true);
    document.addEventListener("focusin", focus, true);
    window.addEventListener("blur", close);
    return () => {
      stay();
      project.current = null;
      document.removeEventListener("pointerout", crossing, true);
      document.removeEventListener("pointerover", crossing, true);
      document.removeEventListener("focusin", focus, true);
      window.removeEventListener("blur", close);
    };
  }, [chainId, root, input, close]);
  return project;
}
