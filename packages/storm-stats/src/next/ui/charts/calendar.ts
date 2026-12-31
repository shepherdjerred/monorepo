/** One year as weeks of Monday-to-Sunday columns. */
import { dayFromNumber } from "./time-series.ts";

const MONTH = new Intl.DateTimeFormat("en-US", {
  month: "short",
  timeZone: "UTC",
});

export function calendarYear(year: number) {
  const first = Date.UTC(year, 0, 1) / 86_400_000;
  const count = Date.UTC(year + 1, 0, 1) / 86_400_000 - first;
  const offset = (new Date(Date.UTC(year, 0, 1)).getUTCDay() + 6) % 7;
  const days = Array.from({ length: count }, (_, index) => ({
    day: dayFromNumber(first + index),
    week: Math.floor((index + offset) / 7),
    weekday: (index + offset) % 7,
  }));
  const months = days
    .filter(({ day }) => day.endsWith("-01"))
    .map(({ day, week }) => ({
      week,
      name: MONTH.format(new Date(`${day}T00:00:00Z`)),
    }));
  return { days, months, weeks: (days.at(-1)?.week ?? 0) + 1 };
}
