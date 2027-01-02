/**
 * One measure over the time of the samples. The shared line chart places
 * whole days, so samples minutes apart are drawn here.
 */
import { TooltipGroup, tooltipMark } from "@shepherdjerred/storm-theme/react";
import {
  ChartFrame,
  useMeasuredWidth,
} from "@shepherdjerred/storm-stats/next/ui/charts/chart-frame.tsx";
import { lineRuns } from "@shepherdjerred/storm-stats/next/ui/charts/line-geometry.ts";
import {
  axisTicks,
  formatValue,
} from "@shepherdjerred/storm-stats/next/ui/charts/scale.ts";
import "@shepherdjerred/storm-stats/next/ui/charts/charts.css";
import { axisTime, sampleTime } from "./health-time.ts";

/** One stretch of the window, or a gap when nothing was recorded in it. */
export type TimeSlot = {
  readonly start: number;
  readonly value: number | null;
  /** The sample the value came from. */
  readonly at: string | null;
};

const LEFT = 44;
const RIGHT = 10;
const TOP = 10;
const BOTTOM = 26;
const HEIGHT = 180;

/**
 * At most `count` equal stretches from `from` to `to`, each with its worst
 * sample, so a short dip survives.
 */
export function timeSlots(
  samples: readonly { readonly at: string; readonly value: number }[],
  { from, to, count }: { from: number; to: number; count: number },
  worst: "low" | "high",
): TimeSlot[] {
  const width = Math.max(1, (to - from) / count);
  const slots: TimeSlot[] = Array.from({ length: count }, (_, index) => ({
    start: from + index * width,
    value: null,
    at: null,
  }));
  for (const sample of samples) {
    const index = Math.min(
      count - 1,
      Math.floor((Date.parse(sample.at) - from) / width),
    );
    const slot = slots[index];
    if (slot === undefined) continue;
    if (
      slot.value === null ||
      (worst === "low" ? sample.value < slot.value : sample.value > slot.value)
    )
      slots[index] = { ...slot, value: sample.value, at: sample.at };
  }
  return slots;
}

export function TimeLine({
  label,
  slots,
  format = formatValue,
  onPin,
  pinned,
}: {
  /** Names the chart and says what is measured. */
  readonly label: string;
  readonly slots: readonly TimeSlot[];
  readonly format?: (value: number) => string;
  /** Null lets the pinned moment go. */
  readonly onPin: (at: string | null) => void;
  readonly pinned: string | null;
}) {
  const [measure, width] = useMeasuredWidth();
  const present = slots.flatMap(({ value }) => (value === null ? [] : [value]));
  const ticks = axisTicks(present);
  const low = ticks[0] ?? 0;
  const high = ticks.at(-1) ?? 1;
  const plot = Math.max(0, width - LEFT - RIGHT);
  const slot = plot / slots.length;
  const x = (index: number) => LEFT + (index + 0.5) * slot;
  const y = (value: number) =>
    TOP + ((high - value) / (high - low)) * (HEIGHT - TOP - BOTTOM);
  const first = slots[0]?.start ?? 0;
  const span = (slots.at(-1)?.start ?? 0) - first;
  const labels = Math.max(2, Math.floor(plot / 90));
  const stride = Math.max(1, Math.ceil(slots.length / labels));
  const pinnedAt = pinned === null ? Number.NaN : Date.parse(pinned);
  // The last stretch is as long as the others: a later time is in none.
  const stretch = (slots[1]?.start ?? Infinity) - first;
  const isPinned = (index: number) =>
    pinnedAt >= (slots[index]?.start ?? Infinity) &&
    pinnedAt < (slots[index + 1]?.start ?? first + slots.length * stretch);
  const rows = slots.flatMap(({ value, at }) =>
    value === null || at === null
      ? []
      : [{ key: at, header: sampleTime(at), cells: [format(value)] }],
  );
  return (
    <ChartFrame
      label={label}
      rowTitle="Reading"
      columnTitles={[label]}
      rows={rows}
    >
      <figcaption>{label}</figcaption>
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
                    y1={y(tick)}
                    y2={y(tick)}
                  />
                  <text x={LEFT - 6} y={y(tick) + 4} textAnchor="end">
                    {format(tick)}
                  </text>
                </g>
              ))}
              {slots.map(({ start }, index) =>
                index % stride === 0 && x(index) < width - 30 ? (
                  <text
                    key={start}
                    aria-hidden="true"
                    x={x(index)}
                    y={HEIGHT - 8}
                    textAnchor="middle"
                  >
                    {axisTime(start, span)}
                  </text>
                ) : null,
              )}
              <g aria-hidden="true">
                {lineRuns(slots.map(({ value }) => value)).map((run) =>
                  run.length === 1 ? (
                    <circle
                      key={run[0]?.index}
                      className="serverDot"
                      cx={x(run[0]?.index ?? 0)}
                      cy={y(run[0]?.value ?? 0)}
                      r="2"
                    />
                  ) : (
                    <polyline
                      key={run[0]?.index}
                      className="statsChartLine serverLine"
                      points={run
                        .map(
                          (point) =>
                            `${String(x(point.index))},${String(y(point.value))}`,
                        )
                        .join(" ")}
                    />
                  ),
                )}
              </g>
              {slots.map(({ start, value, at }, index) =>
                value === null || at === null ? null : (
                  <rect
                    key={start}
                    className="statsChartDay serverSlot"
                    data-pinned={isPinned(index)}
                    // Pressed only for this very sample: another moment can be
                    // pinned inside the same stretch, and choosing this one
                    // then moves the pin rather than releasing it.
                    aria-pressed={at === pinned}
                    x={LEFT + index * slot}
                    y={TOP}
                    width={slot}
                    height={HEIGHT - TOP - BOTTOM}
                    {...tooltipMark(`${sampleTime(at)}: ${format(value)}`, {
                      kind: "link",
                    })}
                    // Choosing a moment pins it, so each is a toggle button.
                    role="button"
                    onClick={() => {
                      onPin(at === pinned ? null : at);
                    }}
                    onKeyDown={(event) => {
                      if (event.key !== "Enter" && event.key !== " ") return;
                      event.preventDefault();
                      // A held key must not pin and release over and over.
                      if (event.repeat) return;
                      onPin(at === pinned ? null : at);
                    }}
                  />
                ),
              )}
            </svg>
          </TooltipGroup>
        )}
      </div>
    </ChartFrame>
  );
}
