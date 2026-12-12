import calendar from "../.cache/seasonal-calendar.json";
import type { SeasonalEvent } from "./seasonal-calendar.ts";

export function loadSeasonalCalendar(): SeasonalEvent[] {
  return calendar;
}
