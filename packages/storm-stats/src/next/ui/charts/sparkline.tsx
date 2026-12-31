/** A small line with no axes, for the shape of a value over days. */
import type { ReactNode } from "react";
import { lineRuns } from "./line-geometry.ts";
import { chartPaint, type ChartColor } from "./palette.ts";
import { formatValue } from "./scale.ts";
import { alignSeries, formatFullDay, type TimeSeries } from "./time-series.ts";
import "./charts.css";

const WIDTH = 100;
const HEIGHT = 32;
/** Keeps the stroke inside the picture. */
const EDGE = 2;

export function Sparkline({
  label,
  points,
  color,
  format = formatValue,
}: {
  /** What is measured, such as "Diamond price". */
  readonly label: string;
  readonly points: TimeSeries["points"];
  /** The theme's accent when left out. */
  readonly color?: ChartColor;
  readonly format?: (value: number) => string;
}): ReactNode {
  const { days, rows } = alignSeries([{ name: label, points }]);
  const runs = lineRuns(rows[0] ?? []);
  const all = runs.flat();
  const first = all[0];
  const last = all.at(-1);
  if (first === undefined || last === undefined)
    return <span className="statsSparklineEmpty stormMuted">No data</span>;
  const values = all.map((point) => point.value);
  const low = Math.min(...values);
  const spread = Math.max(...values) - low;
  const x = (index: number) =>
    days.length === 1
      ? WIDTH / 2
      : EDGE + (index / (days.length - 1)) * (WIDTH - 2 * EDGE);
  // A value that never changes runs through the middle.
  const y = (value: number) =>
    spread === 0
      ? HEIGHT / 2
      : HEIGHT - EDGE - ((value - low) / spread) * (HEIGHT - 2 * EDGE);
  const at = (point: (typeof all)[number]) =>
    `${format(point.value)} on ${formatFullDay(days[point.index] ?? "")}`;

  return (
    <svg
      className="statsSparkline"
      viewBox={`0 0 ${String(WIDTH)} ${String(HEIGHT)}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={
        all.length === 1
          ? `${label}: ${at(first)}`
          : `${label}: from ${at(first)} to ${at(last)}`
      }
      style={{
        color: color === undefined ? "var(--storm-accent)" : chartPaint(color),
      }}
    >
      {runs.map((run) => {
        // One point alone is drawn twice, which the round cap shows as a dot.
        const line = run.length === 1 ? [...run, ...run] : run;
        return (
          <polyline
            key={run[0]?.index}
            points={line
              .map((p) => `${String(x(p.index))},${String(y(p.value))}`)
              .join(" ")}
          />
        );
      })}
    </svg>
  );
}
