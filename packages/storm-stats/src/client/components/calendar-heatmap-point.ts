/** One day of the activity calendar, as the heatmap and its table draw it. */
export type CalendarHeatmapPoint = {
  readonly day: string;
  readonly activeHours: number;
  readonly connectedHours: number;
  readonly sessions: number;
};

export type DayMetric = "players" | "activeHours";

export function dayPath(day: string, metric: DayMetric = "players") {
  return (
    "/explore?" + new URLSearchParams({ from: day, to: day, metric }).toString()
  );
}

export function heatFillForRatio(ratio: number): {
  readonly fill: string;
  readonly opacity: number;
} {
  if (ratio <= 0) {
    return { fill: "var(--bg-subtle)", opacity: 1 };
  }
  if (ratio < 0.25) {
    return { fill: "var(--accent)", opacity: 0.3 };
  }
  if (ratio < 0.5) {
    return { fill: "var(--accent)", opacity: 0.52 };
  }
  return ratio < 0.8
    ? { fill: "var(--accent)", opacity: 0.76 }
    : { fill: "var(--accent)", opacity: 1 };
}
