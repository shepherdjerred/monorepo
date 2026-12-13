import {
  useLayoutEffect,
  useRef,
  type PointerEvent as ReactPointerEvent,
} from "react";

export function isAccessibleActivation(event: MouseEvent): boolean {
  return (
    event.detail === 0 &&
    (!(event instanceof PointerEvent) || !event.pointerType)
  );
}

/** A stationary touch opens help. Consume its eventual click so the same hold cannot play an action. */
export function useInspectionHold() {
  const gesture = useRef<{
    pointer: number;
    x: number;
    y: number;
    timer: ReturnType<typeof setTimeout>;
  } | null>(null);
  const consumed = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const cancel = () => {
      if (gesture.current) clearTimeout(gesture.current.timer);
      gesture.current = null;
    };
    const down = () => {
      cancel();
      consumed.current = null;
    };
    const move = (e: PointerEvent) => {
      const g = gesture.current;
      if (
        g?.pointer === e.pointerId &&
        Math.hypot(e.clientX - g.x, e.clientY - g.y) > 6
      )
        cancel();
    };
    const click = (e: MouseEvent) => {
      if (
        consumed.current &&
        e.target instanceof Node &&
        consumed.current.contains(e.target)
      ) {
        e.preventDefault();
        e.stopImmediatePropagation();
      }
      consumed.current = null;
    };
    const menu = (e: MouseEvent) => {
      if (gesture.current || consumed.current) e.preventDefault();
    };
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointermove", move, true);
    document.addEventListener("pointerup", cancel, true);
    document.addEventListener("pointercancel", cancel, true);
    document.addEventListener("click", click, true);
    document.addEventListener("contextmenu", menu, true);
    globalThis.addEventListener("blur", down);
    return () => {
      cancel();
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerup", cancel, true);
      document.removeEventListener("pointercancel", cancel, true);
      document.removeEventListener("click", click, true);
      document.removeEventListener("contextmenu", menu, true);
      globalThis.removeEventListener("blur", down);
    };
  }, []);
  return (
    event: ReactPointerEvent<HTMLElement>,
    open: (anchor: HTMLElement) => void,
  ) => {
    if (event.pointerType !== "touch" || !event.isPrimary) return;
    const anchor = event.currentTarget;
    gesture.current = {
      pointer: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      timer: setTimeout(() => {
        if (anchor.isConnected && anchor.closest("dialog")?.open !== false) {
          consumed.current = anchor;
          open(anchor);
        }
      }, 525),
    };
  };
}
