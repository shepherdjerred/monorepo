/** Values per day or week, stacked when there is more than one series. */
import { useId, type ReactNode } from "react";
import { ChartFrame, EmptyChart } from "./chart-frame.tsx";
import { stackColumns } from "./column-geometry.ts";
import { axisTicks, formatValue } from "./scale.ts";
import { FillPatterns, fillPaint } from "./series-style.tsx";
import { TimePlot, type TimeScale } from "./time-plot.tsx";
import { alignSeries, formatFullDay, type TimeSeries } from "./time-series.ts";

const WIDEST = 24;
const RADIUS = 4;
/** The strip of panel between two parts of a stack. */
const GAP = 2;

/** A rectangle whose top corners are rounded, for the end of a column. */
function columnEnd(x: number, y: number, width: number, height: number) {
  const r = Math.min(RADIUS, width / 2, height);
  return `M${String(x)} ${String(y + height)}v${String(r - height)}q0 ${String(-r)} ${String(r)} ${String(-r)}h${String(width - 2 * r)}q${String(r)} 0 ${String(r)} ${String(r)}v${String(height - r)}z`;
}

function Columns({
  columns,
  scale,
  patternId,
}: {
  readonly columns: ReturnType<typeof stackColumns>;
  readonly scale: TimeScale;
  readonly patternId: string;
}) {
  const width = Math.min(
    WIDEST,
    scale.slot > 4 ? scale.slot - GAP : scale.slot * 0.8,
  );
  return (
    <g aria-hidden="true">
      {columns.map(({ parts }, day) =>
        parts.map(({ series, from, to }, position) => {
          const x = scale.x(day) - width / 2;
          const bottom = scale.y(from) - (position === 0 ? 0 : GAP);
          // A value that isn't zero is never invisible.
          const height = Math.max(1, bottom - scale.y(to));
          const fill = fillPaint(patternId, series);
          return position === parts.length - 1 ? (
            <path
              key={`${String(day)}-${String(series)}`}
              d={columnEnd(x, bottom - height, width, height)}
              fill={fill}
            />
          ) : (
            <rect
              key={`${String(day)}-${String(series)}`}
              x={x}
              y={bottom - height}
              width={width}
              height={height}
              fill={fill}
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
  format = formatValue,
}: {
  /** Names the chart and says what is counted. */
  readonly label: string;
  /** At most six, stacked from the first. */
  readonly series: readonly TimeSeries[];
  readonly every?: "day" | "week";
  readonly format?: (value: number) => string;
}): ReactNode {
  const patternId = useId();
  const { days, rows } = alignSeries(series, every === "day" ? 1 : 7);
  const columns = stackColumns(rows, days.length);
  if (columns.every((column) => column.missing))
    return <EmptyChart label={label} />;
  const stacked = series.length > 1;
  const period = (index: number) => {
    const day = formatFullDay(days[index] ?? "");
    return every === "day" ? day : `Week of ${day}`;
  };
  const cell = (row: number, index: number) => {
    const value = rows[row]?.[index] ?? null;
    return value === null ? "No data" : format(value);
  };
  const total = (index: number) => {
    const column = columns[index];
    return column === undefined || column.missing
      ? "No data"
      : format(column.total);
  };

  return (
    <ChartFrame
      label={label}
      legend={
        stacked
          ? series.map(({ name }, index) => ({
              name,
              swatch: (
                <svg width="14" height="14" aria-hidden="true">
                  <FillPatterns id={`${patternId}key`} count={series.length} />
                  <rect
                    width="14"
                    height="14"
                    rx="2"
                    fill={fillPaint(`${patternId}key`, index)}
                  />
                </svg>
              ),
            }))
          : []
      }
      rowTitle={every === "day" ? "Day" : "Week of"}
      columnTitles={[
        ...series.map(({ name }) => name),
        ...(stacked ? ["Total"] : []),
      ]}
      rows={days.map((day, index) => ({
        key: day,
        header: formatFullDay(day),
        cells: [
          ...series.map((_, row) => cell(row, index)),
          ...(stacked ? [total(index)] : []),
        ],
      }))}
    >
      <TimePlot
        label={label}
        days={days}
        ticks={axisTicks(columns.map((column) => column.total))}
        describe={(index) =>
          stacked
            ? `${period(index)}: ${series
                .map(({ name }, row) => `${name} ${cell(row, index)}`)
                .join("; ")}; total ${total(index)}`
            : `${period(index)}: ${total(index)}`
        }
      >
        {(scale) => (
          <>
            <FillPatterns id={patternId} count={series.length} />
            <Columns columns={columns} scale={scale} patternId={patternId} />
          </>
        )}
      </TimePlot>
    </ChartFrame>
  );
}
