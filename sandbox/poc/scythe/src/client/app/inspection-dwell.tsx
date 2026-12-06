import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { createPortal } from "react-dom";
import type { InspectionLevel } from "./inspection.tsx";
import { inspectionHost } from "./inspection-host.ts";

const PREVIEW_MS = 525;
const LOCK_MS = 900;
type Target = InspectionLevel & {
  depth: number;
  anchor: Element;
  keyboard: boolean;
};
type Preview = Target & { started: number };
const available = (anchor: Element) =>
  anchor.isConnected && anchor.closest("dialog")?.open !== false;

export function useInspectionDwell(
  pointer: ReturnType<typeof useInspectionPointer>,
) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const pending = useRef<Target | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancel = useCallback((anchor?: Element) => {
    if (anchor && pending.current?.anchor !== anchor) return;
    clearTimeout(timer.current);
    pending.current = null;
    setPreview(null);
  }, []);
  useLayoutEffect(() => {
    const dismiss = () => {
      cancel();
    };
    window.addEventListener("blur", dismiss);
    document.addEventListener("pointerdown", dismiss, true);
    return () => {
      clearTimeout(timer.current);
      window.removeEventListener("blur", dismiss);
      document.removeEventListener("pointerdown", dismiss, true);
    };
  }, [cancel]);
  const start = (target: Target, lock: (level: InspectionLevel) => void) => {
    if (
      target.keyboard
        ? !pointer.current.keyboard
        : pointer.current.pressedAt !== null
    )
      return;
    const last = pending.current;
    if (
      last?.anchor === target.anchor &&
      last.entry.title === target.entry.title &&
      last.keyboard === target.keyboard
    )
      return;
    cancel();
    pending.current = target;
    timer.current = setTimeout(() => {
      if (!available(target.anchor)) {
        cancel();
        return;
      }
      const { x, y } = pointer.current;
      const shown = {
        ...target,
        ...(!target.keyboard && target.depth === 0 ? { cursor: { x, y } } : {}),
        started: performance.now(),
      };
      setPreview(shown);
      timer.current = setTimeout(() => {
        cancel();
        if (available(target.anchor)) lock(shown);
      }, LOCK_MS);
    }, PREVIEW_MS);
  };
  return { preview, start, cancel };
}

/** Capture the actual pointer even when the board's hit target is a projected map anchor. */
export function useInspectionPointer() {
  const pointer = useRef<{
    x: number;
    y: number;
    ring: HTMLProgressElement | null;
    keyboard: boolean;
    pressedAt: { x: number; y: number } | null;
  }>({
    x: 0,
    y: 0,
    ring: null,
    keyboard: false,
    pressedAt: null,
  });
  useLayoutEffect(() => {
    const move = (event: PointerEvent) => {
      if (event.pointerType === "touch") return;
      const current = pointer.current;
      if (
        event.type === "pointermove" &&
        event.buttons === 0 &&
        current.pressedAt &&
        (event.clientX !== current.pressedAt.x ||
          event.clientY !== current.pressedAt.y)
      ) {
        current.pressedAt = null;
      }
      current.x = event.clientX;
      current.y = event.clientY;
      if (current.ring) position(current.ring, current);
    };
    const down = (e: PointerEvent) => {
      pointer.current.keyboard = false;
      pointer.current.pressedAt = { x: e.clientX, y: e.clientY };
    };
    const key = () => {
      pointer.current.keyboard = true;
    };
    document.addEventListener("keydown", key, true);
    document.addEventListener("pointerdown", down, true);
    document.addEventListener("pointermove", move, true);
    document.addEventListener("pointerover", move, true);
    return () => {
      document.removeEventListener("keydown", key, true);
      document.removeEventListener("pointerdown", down, true);
      document.removeEventListener("pointermove", move, true);
      document.removeEventListener("pointerover", move, true);
    };
  }, []);
  return pointer;
}

function position(element: HTMLElement, point: { x: number; y: number }): void {
  element.style.left = String(point.x) + "px";
  element.style.top = String(point.y) + "px";
}

export function InspectionDwellRing({
  preview,
  pointer,
}: {
  preview: Preview;
  pointer: ReturnType<typeof useInspectionPointer>;
}): ReactElement {
  const ring = useRef<HTMLProgressElement>(null);
  useLayoutEffect(() => {
    const el = ring.current;
    if (!el) return;
    const current = pointer.current;
    current.ring = el;
    position(el, current);
    const stepped = globalThis.matchMedia(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    let frame = 0;
    const paint = () => {
      const fraction = Math.min(
        1,
        (performance.now() - preview.started) / LOCK_MS,
      );
      el.value = fraction;
      const visible = stepped ? Math.floor(fraction * 4) / 4 : fraction;
      el.style.setProperty("--charge", String(visible * 360) + "deg");
      if (fraction < 1) frame = requestAnimationFrame(paint);
    };
    paint();
    return () => {
      cancelAnimationFrame(frame);
      current.ring = null;
    };
  }, [pointer, preview]);
  return createPortal(
    <progress
      className="inspection-dwell-ring"
      aria-label="Lock details"
      ref={ring}
      max={1}
      value={0}
    />,
    inspectionHost(preview.anchor),
  );
}
