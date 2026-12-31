/**
 * Values per day or week, stacked by category. Series that go `down` stack
 * below a shared zero line, as money spent does under money earned.
 */
import type { ReactNode } from "react";
import { ChartFrame, EmptyChart } from "./chart-frame.tsx";
import { stackColumns } from "./column-geometry.ts";
import { CHART_COLORS, chartPaint, namedColors } from "./palette.ts";
import { axisTicks, formatValue } from "./scale.ts";
import { TimePlot, type TimeScale } from "./time-plot.tsx";
import { alignSeries, formatFullDay, type TimeSeries } from "./time-series.ts";

const WIDEST = 64;
/** The strip of panel between two columns. */
const BETWEEN = 4;
/** The strip of panel between two parts of a stack. */
const GAP = 1;

export type ColumnSeries = TimeSeries & {
  /** Values are positive either way. */
  readonly direction?: "up" | "down";
};

function Columns({
  columns,
  scale,
  paints,
}: {
  readonly columns: ReturnType<typeof stackColumns>;
  readonly scale: TimeScale;
  readonly paints: readonly string[];
}) {
  const width = Math.min(
    WIDEST,
    scale.slot > 2 * BETWEEN ? scale.slot - BETWEEN : scale.slot * 0.8,
  );
  return (
    <g aria-hidden="true">
      {columns.map(({ parts }, day) =>
        parts.map(({ series, near, far }) => {
          const top = Math.min(scale.y(near), scale.y(far));
          const size = Math.abs(scale.y(near) - scale.y(far));
          return (
            <rect
              key={`${String(day)}-${String(series)}`}
              className="statsChartColumn"
              data-direction={far < 0 ? "down" : "up"}
              x={scale.x(day) - width / 2}
              // The gap is on the side nearer to zero.
              y={far < near ? top + GAP : top}
              width={width}
              // A value that isn't zero is never invisible.
              height={Math.max(1, size - GAP)}
              fill={paints[series]}
            />
          );
        }),
      )}
    </g>
  );
}

export function ColumnChart({
  label,
  series,
  every = "day",
  sides = { up: "Earned", down: "Spent" },
  format = formatValue,
}: {
  /** Names the chart and says what is counted. */
  readonly label: string;
  /**
   * Each stacks out from zero, the first nearest to it. At most ten names; a
   * name may appear once in each direction.
   */
  readonly series: readonly ColumnSeries[];
  readonly every?: "day" | "week";
  /** What the two directions are called, when any series goes down. */
  readonly sides?: { readonly up: string; readonly down: string };
  readonly format?: (value: number) => string;
}): ReactNode {
  const colors = namedColors(series);
  if (colors.size > CHART_COLORS.length)
    throw new Error(
      `This chart tells at most ${String(CHART_COLORS.length)} categories apart; group the rest as "Other"`,
    );
  const keys = series.map(
    ({ name, direction = "up" }) => `${direction}-${name}`,
  );
  if (new Set(keys).size !== keys.length)
    throw new Error("A category appears twice in one direction");
  const { days, rows } = alignSeries(series, every === "day" ? 1 : 7);
  const columns = stackColumns(
    series.map(({ direction }, index) => ({
      values: rows[index] ?? [],
      down: direction === "down",
    })),
    days.length,
  );
  if (columns.every((column) => column.missing))
    return <EmptyChart label={label} />;

  const stacked = series.length > 1;
  const mirrored = series.some(({ direction }) => direction === "down");
  const directions = mirrored ? (["up", "down"] as const) : (["up"] as const);
  const period = (index: number) => {
    const day = formatFullDay(days[index] ?? "");
    return every === "day" ? day : `Week of ${day}`;
  };
  const cell = (row: number, index: number) => {
    const value = rows[row]?.[index] ?? null;
    return value === null ? "No data" : format(value);
  };
  const total = (index: number, direction: "up" | "down") => {
    const column = columns[index];
    return column === undefined || column.missing
      ? "No data"
      : format(column[direction]);
  };
  /** One direction's total, and the parts that aren't zero. */
  const side = (index: number, direction: "up" | "down") => {
    const parts = series.flatMap((entry, row) =>
      (entry.direction ?? "up") === direction && (rows[row]?.[index] ?? 0) !== 0
        ? [`${entry.name} ${cell(row, index)}`]
        : [],
    );
    const name = mirrored ? sides[direction] : "Total";
    const list = parts.length === 0 ? "" : ` (${parts.join("; ")})`;
    return `${name} ${total(index, direction)}${list}`;
  };
  const describe = (index: number) => {
    if (!stacked) {
      const direction = series[0]?.direction ?? "up";
      // "Spent 25", not a bare number that reads as earned.
      const named = mirrored && columns[index]?.missing !== true;
      const name = named ? `${sides[direction]} ` : "";
      return `${period(index)}: ${name}${total(index, direction)}`;
    }
    if (columns[index]?.missing === true) return `${period(index)}: No data`;
    return `${period(index)}: ${directions.map((direction) => side(index, direction)).join(". ")}`;
  };
  const title = (entry: ColumnSeries) =>
    mirrored
      ? `${entry.name} ${sides[entry.direction ?? "up"].toLowerCase()}`
      : entry.name;
  const totalTitles = mirrored
    ? directions.map((d) => `Total ${sides[d].toLowerCase()}`)
    : ["Total"];

  return (
    <ChartFrame
      label={label}
      legend={
        stacked
          ? [...colors].map(([name, color]) => ({
              name,
              swatch: (
                <span
                  className="statsChartSwatch"
                  style={{ background: chartPaint(color) }}
                  aria-hidden="true"
                />
              ),
            }))
          : []
      }
      rowTitle={every === "day" ? "Day" : "Week of"}
      columnTitles={[
        ...series.map((entry) => title(entry)),
        ...(stacked ? totalTitles : []),
      ]}
      rows={days.map((day, index) => ({
        key: day,
        header: formatFullDay(day),
        cells: [
          ...series.map((_, row) => cell(row, index)),
          ...(stacked ? directions.map((d) => total(index, d)) : []),
        ],
      }))}
    >
      <TimePlot
        label={label}
        days={days}
        height={260}
        // Below the line is money the other way, not a negative amount.
        magnitudes={mirrored}
        ticks={axisTicks(
          columns.flatMap(({ up, down }) => [up, -down]),
          mirrored ? 6 : 4,
        )}
        describe={describe}
      >
        {(scale) => (
          <Columns
            columns={columns}
            scale={scale}
            paints={series.map(({ name }) =>
              chartPaint(colors.get(name) ?? "grey"),
            )}
          />
        )}
      </TimePlot>
      {mirrored ? (
        <p className="statsChartNote stormMuted">
          Above the line: {sides.up.toLowerCase()}. Below it:{" "}
          {sides.down.toLowerCase()}.
        </p>
      ) : null}
    </ChartFrame>
  );
}
