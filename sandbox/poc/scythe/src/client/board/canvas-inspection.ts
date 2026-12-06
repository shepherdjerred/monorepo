import { useMemo, useRef } from "react";
import { useInspection } from "#client/app/inspection.tsx";
import { useAssets } from "#client/app/asset-context.tsx";
import { inspectTerritory } from "#client/board/inspect-territory.ts";
import {
  visibleBoardAtDraft,
  type BoardDecision,
} from "#client/board/board-decisions.ts";

export function useCanvasInspection(
  input: BoardDecision,
  markers: Map<string, HTMLDivElement>,
) {
  const inspection = useInspection();
  const { getAssetUrl } = useAssets();
  const state = useMemo(() => visibleBoardAtDraft(input), [input]);
  const latest = useRef({ state, inspection, getAssetUrl });
  latest.current = { state, inspection, getAssetUrl };
  return useMemo(() => {
    let suppress = false;
    let hovering: Element | undefined;
    const open = (id: string, preview = false) => {
      const anchor = markers.get(id);
      if (!anchor) return;
      const args = latest.current;
      const entry = inspectTerritory(args.state, id, args.getAssetUrl);
      if (preview) args.inspection.preview(entry, anchor);
      else args.inspection.inspect(entry, anchor);
    };
    const leave = () => {
      if (hovering) latest.current.inspection.leave(hovering);
      hovering = undefined;
    };
    return {
      suppressPick: () => suppress,
      bind: (
        canvas: HTMLCanvasElement,
        hit: (event: PointerEvent) => string | null,
      ) => {
        let hold: ReturnType<typeof setTimeout> | undefined;
        let origin: { x: number; y: number } | null = null;
        const cancelHold = () => {
          globalThis.clearTimeout(hold);
          origin = null;
        };
        const down = (ev: PointerEvent) => {
          suppress = false;
          cancelHold();
          leave();
          const id = hit(ev);
          if (id === null || ev.pointerType === "mouse" || !ev.isPrimary)
            return;
          origin = { x: ev.clientX, y: ev.clientY };
          hold = globalThis.setTimeout(() => {
            suppress = true;
            open(id);
          }, 450);
        };
        const move = (ev: PointerEvent) => {
          if (
            origin &&
            Math.hypot(ev.clientX - origin.x, ev.clientY - origin.y) > 6
          )
            cancelHold();
          if (ev.pointerType !== "mouse" || ev.buttons !== 0) return;
          const id = hit(ev);
          const anchor = id === null ? undefined : markers.get(id);
          if (hovering === anchor) return;
          leave();
          hovering = anchor;
          if (id !== null && anchor) open(id, true);
        };
        const exit = () => {
          cancelHold();
          leave();
        };
        canvas.addEventListener("pointerdown", down, true);
        canvas.addEventListener("pointermove", move);
        canvas.addEventListener("pointerup", cancelHold, true);
        canvas.addEventListener("pointercancel", exit);
        canvas.addEventListener("pointerleave", exit);
        canvas.addEventListener("wheel", leave, { passive: true });
        return () => {
          exit();
          canvas.removeEventListener("pointerdown", down, true);
          canvas.removeEventListener("pointermove", move);
          canvas.removeEventListener("pointerup", cancelHold, true);
          canvas.removeEventListener("pointercancel", exit);
          canvas.removeEventListener("pointerleave", exit);
          canvas.removeEventListener("wheel", leave);
        };
      },
    };
  }, [markers]);
}
