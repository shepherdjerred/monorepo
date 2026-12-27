import { useCallback, useState } from "react";

/* The SVG is drawn at its rendered width (one viewBox unit = one CSS pixel),
   so axis labels keep their font size instead of shrinking with the chart. */
const DEFAULT_SVG_WIDTH = 760;
const MIN_SVG_WIDTH = 240;

export function useChartWidth(): readonly [
  (node: HTMLDivElement | null) => (() => void) | undefined,
  number,
] {
  const [width, setWidth] = useState(DEFAULT_SVG_WIDTH);
  const ref = useCallback((node: HTMLDivElement | null) => {
    if (node === null) {
      return;
    }
    const observer = new ResizeObserver((entries) => {
      const measured = entries[0]?.contentRect.width ?? DEFAULT_SVG_WIDTH;
      setWidth(Math.max(MIN_SVG_WIDTH, Math.round(measured)));
    });
    observer.observe(node);
    return () => {
      observer.disconnect();
    };
  }, []);
  return [ref, width] as const;
}

export function tickAnchor(
  index: number,
  count: number,
): "start" | "middle" | "end" {
  if (index === 0) {
    return "start";
  }
  return index === count - 1 ? "end" : "middle";
}
