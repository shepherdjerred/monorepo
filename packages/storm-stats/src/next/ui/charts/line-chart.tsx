/** One or more series over days. */
import type { ReactNode } from "react";
import { ChartFrame, EmptyChart } from "./chart-frame.tsx";
import { lineRuns } from "./line-geometry.ts";
import { axisTicks, formatValue } from "./scale.ts";
import { chartPaint, namedColors } from "./palette.ts";
import { TimePlot, type TimeScale } from "./time-plot.tsx";
import { alignSeries, formatFullDay, type TimeSeries } from "./time-series.ts";

/** A dash per series too, so colour is never the only cue. */
const DASHES = [undefined, "8 4", "2 4", "10 4 2 4"] as const;

function Line({
  values,
  color,
  dash,
  scale,
}: {
  readonly values: readonly (number | null)[];
  readonly color: string;
  readonly dash: string | undefined;
  readonly scale: TimeScale;
}) {
  return (
    <g aria-hidden="true">
      {lineRuns(values).map((run) => {
        const [first] = run;
        if (first === undefined) return null;
        // A day with gaps on both sides has no line, so it gets a dot.
        return run.length === 1 ? (
          <circle
            key={first.index}
            className="statsChartDot"
            cx={scale.x(first.index)}
            cy={scale.y(first.value)}
            r="4"
            fill={color}
          />
        ) : (
          <polyline
            key={first.index}
            className="statsChartLine"
            points={run
              .map(
                (point) =>
                  `${String(scale.x(point.index))},${String(scale.y(point.value))}`,
              )
              .join(" ")}
            stroke={color}
            strokeDasharray={dash}
          />
        );
      })}
    </g>
  );
}

function Swatch({
  color,
  dash,
}: {
  readonly color: string;
  readonly dash: string | undefined;
}) {
  return (
    <svg width="28" height="8" aria-hidden="true">
      <line
        x1="0"
        x2="28"
        y1="4"
        y2="4"
        stroke={color}
        strokeWidth="2.5"
        strokeDasharray={dash}
      />
    </svg>
  );
}

export function LineChart({
  label,
  series,
  format = formatValue,
  legend = series.length > 1,
}: {
  /** Names the chart and says what is counted. */
  readonly label: string;
  /** At most four. */
  readonly series: readonly TimeSeries[];
  readonly format?: (value: number) => string;
  readonly legend?: boolean;
}): ReactNode {
  if (series.length > DASHES.length)
    throw new Error(
      `This chart tells at most ${String(DASHES.length)} lines apart`,
    );
  const colors = namedColors(series);
  const paint = (name: string) => chartPaint(colors.get(name) ?? "grey");
  const { days, rows } = alignSeries(series);
  const present = rows.flat().filter((value) => value !== null);
  if (present.length === 0) return <EmptyChart label={label} />;
  const cell = (row: number, day: number) => {
    const value = rows[row]?.[day] ?? null;
    return value === null ? "No data" : format(value);
  };

  return (
    <ChartFrame
      label={label}
      legend={
        legend
          ? series.map(({ name }, index) => ({
              name,
              swatch: <Swatch color={paint(name)} dash={DASHES[index]} />,
            }))
          : []
      }
      rowTitle="Day"
      columnTitles={series.map(({ name }) => name)}
      rows={days.map((day, index) => ({
        key: day,
        header: formatFullDay(day),
        cells: series.map((_, row) => cell(row, index)),
      }))}
    >
      <TimePlot
        label={label}
        days={days}
        ticks={axisTicks(present)}
        describe={(index) =>
          `${formatFullDay(days[index] ?? "")}: ${series
            .map(({ name }, row) => `${name} ${cell(row, index)}`)
            .join("; ")}`
        }
      >
        {(scale) =>
          rows.map((values, index) => (
            <Line
              key={series[index]?.name}
              values={values}
              color={paint(series[index]?.name ?? "")}
              dash={DASHES[index]}
              scale={scale}
            />
          ))
        }
      </TimePlot>
    </ChartFrame>
  );
}
