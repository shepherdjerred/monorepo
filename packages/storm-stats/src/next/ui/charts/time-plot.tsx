/** The plot that line and column charts share: axes, and a stop per day. */
import type { ReactNode } from "react";
import { TooltipGroup, tooltipMark } from "@shepherdjerred/storm-theme/react";
import {
  formatCalendarDayLabel,
  formatCompact,
} from "@shepherdjerred/storm-stats/web/format.ts";
import { useMeasuredWidth } from "./chart-frame.tsx";
import { labelledIndices } from "./scale.ts";

const HEIGHT = 220;
const LEFT = 44;
const RIGHT = 10;
const TOP = 10;
const BOTTOM = 26;

export type TimeScale = {
  /** The middle of a day. */
  readonly x: (index: number) => number;
  readonly y: (value: number) => number;
  /** The width each day has. */
  readonly slot: number;
};

function anchorFor(x: number, width: number) {
  if (x < LEFT + 24) return "start";
  return x > width - 30 ? "end" : "middle";
}

export function TimePlot({
  label,
  days,
  ticks,
  describe,
  children,
}: {
  readonly label: string;
  readonly days: readonly string[];
  readonly ticks: readonly number[];
  /** The tooltip and accessible name of one day. */
  readonly describe: (index: number) => string;
  /** The marks, drawn inside the SVG. */
  readonly children: (scale: TimeScale) => ReactNode;
}): ReactNode {
  const [measure, width] = useMeasuredWidth();
  const low = ticks[0] ?? 0;
  const high = ticks.at(-1) ?? 1;
  const plot = Math.max(0, width - LEFT - RIGHT);
  const slot = plot / days.length;
  const scale: TimeScale = {
    slot,
    x: (index) => LEFT + (index + 0.5) * slot,
    y: (value) =>
      TOP + ((high - value) / (high - low)) * (HEIGHT - TOP - BOTTOM),
  };

  return (
    <div ref={measure} className="statsChartPlot">
      {width === 0 ? null : (
        <TooltipGroup label={label}>
          <svg width={width} height={HEIGHT}>
            {ticks.map((tick) => (
              <g key={tick} aria-hidden="true">
                <line
                  className={tick === 0 ? "statsChartBase" : "statsChartGrid"}
                  x1={LEFT}
                  x2={width - RIGHT}
                  y1={scale.y(tick)}
                  y2={scale.y(tick)}
                />
                <text x={LEFT - 6} y={scale.y(tick) + 4} textAnchor="end">
                  {formatCompact(tick)}
                </text>
              </g>
            ))}
            {labelledIndices(days.length, plot).map((index) => (
              <text
                key={index}
                aria-hidden="true"
                x={scale.x(index)}
                y={HEIGHT - 8}
                textAnchor={anchorFor(scale.x(index), width)}
              >
                {formatCalendarDayLabel(days[index] ?? "")}
              </text>
            ))}
            {children(scale)}
            {days.map((day, index) => (
              <rect
                key={day}
                className="statsChartDay"
                x={LEFT + index * slot}
                y={TOP}
                width={slot}
                height={HEIGHT - TOP - BOTTOM}
                {...tooltipMark(describe(index))}
              />
            ))}
          </svg>
        </TooltipGroup>
      )}
    </div>
  );
}
