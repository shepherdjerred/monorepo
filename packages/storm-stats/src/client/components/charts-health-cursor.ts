import {
  createContext,
  useContext,
  useMemo,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import type { ServerHealthSamplePoint } from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  computeTimeScaledX,
  findNearestXIndex,
} from "./charts-health-series.ts";

type Cursor = {
  readonly index: number;
  readonly pinned: boolean;
  readonly preview: (point: ServerHealthSamplePoint) => void;
  readonly pin: (point: ServerHealthSamplePoint) => void;
  readonly clear: () => void;
};
export const HealthCursorContext = createContext<Cursor | null>(null);

/** Only the drawing is reduced. All interaction and readouts use the original series. */
export function useHealthCursor(
  points: readonly ServerHealthSamplePoint[],
  left: number,
  width: number,
) {
  const cursor = useContext(HealthCursorContext);
  const index = cursor?.index ?? points.length - 1;
  const x = useMemo(
    () => computeTimeScaledX(points, left, width),
    [points, left, width],
  );
  function select(indexToShow: number, pin: boolean) {
    const point = points[indexToShow];
    if (point === undefined || cursor === null) return;
    if (pin) cursor.pin(point);
    else cursor.preview(point);
  }
  function pointer(event: PointerEvent<SVGRectElement>) {
    const pin = event.type === "pointerup";
    if (!event.isPrimary || (!pin && cursor?.pinned === true)) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const at = left + ((event.clientX - rect.left) / rect.width) * width;
    select(findNearestXIndex(x, at), pin);
  }
  function keyDown(event: KeyboardEvent<HTMLDivElement>) {
    const target: Partial<Record<string, number>> = {
      Home: 0,
      End: points.length - 1,
      ArrowLeft: Math.max(0, index - 1),
      ArrowRight: Math.min(points.length - 1, index + 1),
      Enter: index,
      " ": index,
    };
    const next = target[event.key];
    if (event.key === "Escape") {
      event.preventDefault();
      cursor?.clear();
    } else if (next !== undefined) {
      event.preventDefault();
      select(
        next,
        cursor?.pinned === true || event.key === "Enter" || event.key === " ",
      );
    }
  }
  return { selected: points[index], x: x[index] ?? left, pointer, keyDown };
}
