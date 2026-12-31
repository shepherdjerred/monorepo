/** Stats covers 2026 onwards, by Pacific date. */
export const STATS_START_DAY = "2026-01-01";
/** Midnight Pacific on that day, as stored times are written (UTC). */
export const STATS_START_AT = "2026-01-01T08:00:00.000Z";

type DayColumn = `${"" | `${string}.` | `${string}_`}day`;
type TimeColumn = `${string}_at` | `${"" | `${string}.`}since`;

/**
 * The SQL condition keeping a dated row. The column's name says whether it
 * holds a Pacific day or a UTC time, which need different bounds.
 */
export function sinceStatsStart(column: DayColumn | TimeColumn): string {
  const start = column.endsWith("day") ? STATS_START_DAY : STATS_START_AT;
  return `${column} >= '${start}'`;
}
