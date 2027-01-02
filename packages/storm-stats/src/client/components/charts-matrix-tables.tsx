import { SpaLink } from "./spa-link.tsx";
import { useRef, type ReactNode } from "react";
import type { PunchcardCell } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  formatCalendarDayLabel,
  formatCount,
  formatHours,
  formatInt,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import {
  dayPath,
  type CalendarHeatmapPoint,
} from "./calendar-heatmap-point.ts";
import { ResponsiveTable, useHorizontalOverflow } from "./sortable-table.tsx";

/*
 * Data-table equivalents of the matrix charts. The SVGs are aria-hidden with
 * pointer-only readouts, so each sits beside a collapsed table that keyboard
 * and screen reader users can reach (WCAG 1.1.1, 2.1.1).
 */

export const DAY_NAMES = [
  "Mon",
  "Tue",
  "Wed",
  "Thu",
  "Fri",
  "Sat",
  "Sun",
] as const;

export function formatHourSlot(hour: number): string {
  return `${String(hour).padStart(2, "0")}:00`;
}

/** Keyboard and screen reader equivalent of the punchcard: hours × weekdays. */
export function PunchcardTable({
  cellMap,
}: {
  readonly cellMap: ReadonlyMap<string, PunchcardCell>;
}) {
  return (
    <details className="session-disclosure">
      <summary>
        <span className="panel-subtitle">
          View punchcard as a table (active hours by hour and weekday)
        </span>
      </summary>
      <div style={{ padding: "0.65rem" }}>
        <ResponsiveTable
          caption="Active hours by Pacific hour and weekday"
          compact
        >
          <thead>
            <tr>
              <th scope="col">Hour (PT)</th>
              {DAY_NAMES.map((day) => (
                <th key={day} scope="col" className="num-col">
                  {day}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: 24 }, (_, hour) => (
              <tr key={hour}>
                <th scope="row">{formatHourSlot(hour)}</th>
                {DAY_NAMES.map((day, dayIdx) => (
                  <td key={day} data-label={day} className="num-col">
                    {formatHours(
                      cellMap.get(`${String(dayIdx)}-${String(hour)}`)
                        ?.activeHours ?? 0,
                    )}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </ResponsiveTable>
      </div>
    </details>
  );
}

/** Keyboard and screen reader equivalent of the calendar: each played day. */
export function CalendarTable({
  exploreDays = false,
  days,
  caption,
}: {
  readonly days: readonly CalendarHeatmapPoint[];
  readonly exploreDays?: boolean;
  readonly caption: string;
}) {
  const playedDays = days.filter((day) => day.connectedHours > 0).toReversed();
  return (
    <details className="session-disclosure">
      <summary>
        <span className="panel-subtitle">
          View calendar as a table ({formatCount(playedDays.length, "day")} with
          play, newest first)
        </span>
      </summary>
      <div style={{ padding: "0.65rem" }}>
        {playedDays.length === 0 ? (
          <p className="panel-subtitle">No play recorded in this period.</p>
        ) : (
          <ResponsiveTable caption={caption} compact>
            <thead>
              <tr>
                <th scope="col">Day</th>
                <th scope="col" className="num-col">
                  Active
                </th>
                <th scope="col" className="num-col">
                  Connected
                </th>
                <th scope="col" className="num-col">
                  Sessions
                </th>
              </tr>
            </thead>
            <tbody>
              {playedDays.map((day) => (
                <tr key={day.day}>
                  <th scope="row">
                    {exploreDays ? (
                      <SpaLink href={dayPath(day.day)}>{day.day}</SpaLink>
                    ) : (
                      day.day
                    )}{" "}
                    ({formatCalendarDayLabel(day.day)})
                  </th>
                  <td data-label="Active" className="num-col">
                    {formatHours(day.activeHours)}
                  </td>
                  <td data-label="Connected" className="num-col">
                    {formatHours(day.connectedHours)}
                  </td>
                  <td data-label="Sessions" className="num-col">
                    {formatInt(day.sessions)}
                  </td>
                </tr>
              ))}
            </tbody>
          </ResponsiveTable>
        )}
      </div>
    </details>
  );
}

/**
 * The matrix SVGs keep a minimum width and scroll sideways on phones. While
 * they overflow, the scroller is a labelled, focusable region so keyboard
 * users can scroll it; the SVG itself stays aria-hidden.
 */
export function ChartScroller({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const scrollable = useHorizontalOverflow(ref);
  return (
    <div
      ref={ref}
      className="chart-svg-wrap"
      {...(scrollable
        ? { tabIndex: 0, role: "region", "aria-label": label }
        : {})}
    >
      {children}
    </div>
  );
}
