import calendar from "#cache/seasonal-calendar.json";
import type { SeasonalEvent } from "@shepherdjerred/storm-theme/seasonal-calendar";

export function loadSeasonalCalendar(): SeasonalEvent[] {
  return calendar;
}
