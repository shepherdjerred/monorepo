/**
 * Each day beside the same day one period earlier. The shared column chart
 * stacks its series, so this draws its pair of columns on the shared plot.
 */
import {
  ChartFrame,
  EmptyChart,
} from "@shepherdjerred/storm-stats/next/ui/charts/chart-frame.tsx";
import {
  axisTicks,
  formatValue,
} from "@shepherdjerred/storm-stats/next/ui/charts/scale.ts";
import { TimePlot } from "@shepherdjerred/storm-stats/next/ui/charts/time-plot.tsx";
import { formatFullDay } from "@shepherdjerred/storm-stats/next/ui/charts/time-series.ts";

export type PairedDay = {
  readonly day: string;
  readonly value: number | null;
  /** The day it is compared with, when the records reach back that far. */
  readonly before: {
    readonly day: string;
    readonly value: number | null;
  } | null;
};

/** Column values are written out while there is room for them. */
const WRITTEN = 10;

const text = (value: number | null) =>
  value === null ? "No data" : formatValue(value);

export function PairedColumns({
  label,
  days,
  current,
  previous,
}: {
  readonly label: string;
  readonly days: readonly PairedDay[];
  /** The legend's names for the two columns. */
  readonly current: string;
  readonly previous: string;
}) {
  const values = days.flatMap(({ value, before }) =>
    [value, before?.value ?? null].filter((each) => each !== null),
  );
  if (values.length === 0) return <EmptyChart label={label} />;
  const compared = days.some(({ before }) => before !== null);

  return (
    <ChartFrame
      label={label}
      legend={
        compared
          ? [current, previous].map((name, index) => ({
              name,
              swatch: (
                <span
                  className="statsChartSwatch serverSwatch"
                  data-series={index === 0 ? "current" : "previous"}
                  aria-hidden="true"
                />
              ),
            }))
          : []
      }
      rowTitle="Day"
      columnTitles={compared ? [current, previous] : [current]}
      rows={days.map(({ day, value, before }) => ({
        key: day,
        header: formatFullDay(day),
        cells: compared
          ? [text(value), text(before?.value ?? null)]
          : [text(value)],
      }))}
    >
      <TimePlot
        label={label}
        days={days.map(({ day }) => day)}
        // Room above the tallest column for its number.
        ticks={axisTicks([...values, Math.max(0, ...values) * 1.12])}
        describe={(index) => {
          const pair = days[index];
          if (pair === undefined) return "";
          const before =
            pair.before === null
              ? ""
              : `, ${text(pair.before.value)} on ${formatFullDay(pair.before.day)}`;
          return `${formatFullDay(pair.day)}: ${text(pair.value)}${before}`;
        }}
      >
        {(scale) => {
          const pair = compared ? 2 : 1;
          const width = Math.max(1, Math.min(44, (scale.slot * 0.8) / pair));
          return (
            <g aria-hidden="true">
              {days.map(({ day, value, before }, index) => {
                const columns = compared
                  ? [value, before?.value ?? null]
                  : [value];
                return columns.map((each, side) => {
                  if (each === null) return null;
                  const x = scale.x(index) - (width * pair) / 2 + side * width;
                  return (
                    <g key={`${day}-${String(side)}`}>
                      <rect
                        className="serverColumn"
                        data-series={side === 0 ? "current" : "previous"}
                        x={x}
                        y={scale.y(each)}
                        width={Math.max(1, width - 2)}
                        height={Math.max(1, scale.y(0) - scale.y(each))}
                      />
                      {side === 0 && days.length <= WRITTEN ? (
                        <text
                          className="serverColumnValue"
                          x={x + width / 2}
                          y={scale.y(each) - 4}
                          textAnchor="middle"
                        >
                          {formatValue(each)}
                        </text>
                      ) : null}
                    </g>
                  );
                });
              })}
            </g>
          );
        }}
      </TimePlot>
    </ChartFrame>
  );
}
