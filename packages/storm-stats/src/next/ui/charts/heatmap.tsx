/** Two grids of shaded cells: weekday by hour, and the days of a year. */
import { useCallback, type CSSProperties, type ReactNode } from "react";
import { TooltipGroup, tooltipMark } from "@shepherdjerred/storm-theme/react";
import { calendarYear } from "./calendar.ts";
import { ChartFrame, EmptyChart } from "./chart-frame.tsx";
import { formatValue } from "./scale.ts";
import { formatFullDay } from "./time-series.ts";

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] as const;
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const STEPS = [1, 2, 3, 4] as const;

/** 0 for zero, then four even steps up to the largest value; else no data. */
function shade(value: number | undefined, max: number): string {
  if (value === undefined) return "none";
  if (value < 0) throw new Error("A heatmap value can't be negative");
  return String(value === 0 ? 0 : Math.ceil((value / max) * STEPS.length));
}

function HeatKey({
  max,
  format,
  partial,
}: {
  readonly max: number;
  readonly format: (value: number) => string;
  /** Whether some cells have no data. */
  readonly partial: boolean;
}) {
  return (
    <p className="statsHeatKey">
      <span className="statsHeatCell" data-shade="0" aria-hidden="true" />
      {format(0)}
      {STEPS.map((step) => (
        <span
          key={step}
          className="statsHeatCell"
          data-shade={step}
          aria-hidden="true"
        />
      ))}
      {format(max)}
      {partial ? (
        <>
          <span
            className="statsHeatCell"
            data-shade="none"
            aria-hidden="true"
          />
          No data
        </>
      ) : null}
    </p>
  );
}

const place = (column: number, row: number, span = 1): CSSProperties => ({
  gridColumn: `${String(column)} / span ${String(span)}`,
  gridRow: row,
});

function hourName(hour: number): string {
  return `${String(hour % 12 || 12)}${hour < 12 ? "am" : "pm"}`;
}

export function WeekHourHeatmap({
  label,
  cells,
  format = formatValue,
}: {
  /** Names the chart and says what is counted. */
  readonly label: string;
  /** `dayOfWeek` 0 is Monday. A cell that is left out has no data. */
  readonly cells: readonly {
    readonly dayOfWeek: number;
    readonly hour: number;
    readonly value: number;
  }[];
  readonly format?: (value: number) => string;
}): ReactNode {
  if (cells.length === 0) return <EmptyChart label={label} />;
  const values = new Map(
    cells.map((cell) => {
      if (WEEKDAYS[cell.dayOfWeek] === undefined || !HOURS.includes(cell.hour))
        throw new Error("A heatmap cell is outside the week");
      return [`${String(cell.dayOfWeek)}-${String(cell.hour)}`, cell.value];
    }),
  );
  const max = Math.max(0, ...values.values());
  const valueAt = (day: number, hour: number) =>
    values.get(`${String(day)}-${String(hour)}`);
  const text = (value: number | undefined) =>
    value === undefined ? "No data" : format(value);

  return (
    <ChartFrame
      label={label}
      rowTitle="Hour"
      columnTitles={WEEKDAYS}
      rows={HOURS.map((hour) => ({
        key: String(hour),
        header: hourName(hour),
        cells: WEEKDAYS.map((_, day) => text(valueAt(day, hour))),
      }))}
    >
      <TooltipGroup label={label} className="statsHeatWeek">
        {HOURS.filter((hour) => hour % 6 === 0).map((hour) => (
          <span key={hour} aria-hidden="true" style={place(hour + 2, 1, 6)}>
            {hourName(hour)}
          </span>
        ))}
        {WEEKDAYS.map((name, day) => (
          <span key={name} aria-hidden="true" style={place(1, day + 2)}>
            {name}
          </span>
        ))}
        {WEEKDAYS.flatMap((name, day) =>
          HOURS.map((hour) => (
            <span
              key={`${name}-${String(hour)}`}
              className="statsHeatCell"
              data-shade={shade(valueAt(day, hour), max)}
              style={place(hour + 2, day + 2)}
              {...tooltipMark(
                `${name} ${hourName(hour)}: ${text(valueAt(day, hour))}`,
              )}
            />
          )),
        )}
      </TooltipGroup>
      <HeatKey
        max={max}
        format={format}
        partial={values.size < WEEKDAYS.length * HOURS.length}
      />
    </ChartFrame>
  );
}

export function CalendarHeatmap({
  label,
  year,
  days,
  format = formatValue,
}: {
  /** Names the chart and says what is counted. */
  readonly label: string;
  readonly year: number;
  /** A day that is left out has no data; pass zero for a quiet day. */
  readonly days: readonly { readonly day: string; readonly value: number }[];
  readonly format?: (value: number) => string;
}): ReactNode {
  const calendar = calendarYear(year);
  const values = new Map(days.map(({ day, value }) => [day, value]));
  const known = calendar.days.filter(({ day }) => values.has(day));
  if (known.length !== days.length)
    throw new Error(`Calendar days must be different days of ${String(year)}`);
  const max = Math.max(0, ...values.values());
  const latest = known.at(-1)?.week ?? 0;
  // A narrow screen starts scrolled to the latest data, not to January.
  const showLatest = useCallback(
    (element: HTMLDivElement | null) => {
      if (element === null) return;
      const share = (latest + 2) / (calendar.weeks + 1);
      element.scrollLeft = element.scrollWidth * share - element.clientWidth;
    },
    [latest, calendar.weeks],
  );
  if (known.length === 0) return <EmptyChart label={label} />;
  const text = (day: string) => {
    const value = values.get(day);
    return value === undefined ? "No data" : format(value);
  };

  return (
    <ChartFrame
      label={label}
      rowTitle="Day"
      columnTitles={["Value"]}
      rows={known.map(({ day }) => ({
        key: day,
        header: formatFullDay(day),
        cells: [text(day)],
      }))}
    >
      <div ref={showLatest} className="statsHeatScroll">
        <TooltipGroup
          label={label}
          className="statsHeatYear"
          style={{
            gridTemplateColumns: `max-content repeat(${String(calendar.weeks)}, 12px)`,
          }}
        >
          {calendar.months.map(({ name, week }) => (
            <span key={name} aria-hidden="true" style={place(week + 2, 1, 3)}>
              {name}
            </span>
          ))}
          {[0, 2, 4].map((weekday) => (
            <span
              key={weekday}
              className="statsHeatWeekday"
              aria-hidden="true"
              style={place(1, weekday + 2)}
            >
              {WEEKDAYS[weekday]}
            </span>
          ))}
          {calendar.days.map(({ day, week, weekday }) => (
            <span
              key={day}
              className="statsHeatCell"
              data-shade={shade(values.get(day), max)}
              style={place(week + 2, weekday + 2)}
              {...tooltipMark(`${formatFullDay(day)}: ${text(day)}`)}
            />
          ))}
        </TooltipGroup>
      </div>
      <HeatKey
        max={max}
        format={format}
        partial={known.length < calendar.days.length}
      />
    </ChartFrame>
  );
}
