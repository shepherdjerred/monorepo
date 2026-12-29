import { queryOptions } from "@tanstack/react-query";
import type { QueryOutcome } from "@shepherdjerred/loaded";
import {
  CalendarPageSchema,
  type CalendarEvent,
} from "#shared/household/calendar.ts";
import { ApiError, readApi, STALE_TIME } from "#client/api.ts";
import { readEveryPage } from "#client/ui/use-cursor-list.ts";
import type { CivilDate } from "./dates.ts";
import { calendarReadPath, type CalendarReadFilters } from "./view.ts";

export type CalendarReadData = {
  events: readonly CalendarEvent[];
  tbaCount: number;
  totalCount: number;
};

export const EMPTY_CALENDAR_READ: CalendarReadData = {
  events: [],
  tbaCount: 0,
  totalCount: 0,
};

function calendarQueryKey(
  filters: CalendarReadFilters,
  range: { from: CivilDate; to: CivilDate } | null,
) {
  if (filters.view === "tba") {
    return ["calendar", "tba", filters.kind, filters.status] as const;
  }
  const base = [
    "calendar",
    range?.from ?? "",
    range?.to ?? "",
    filters.kind,
    filters.status,
  ] as const;
  return filters.includeOwned === true ? ([...base, "owned"] as const) : base;
}

/**
 * The releases of a range of days (or the TBA queue), with the cache key
 * they are kept under. Reads every page so the calendar never has a hole.
 *
 * Home's week reads through this too, so the two pages share one cached
 * answer per range and a refresh of the calendar reaches both.
 */
export function calendarRead(
  filters: CalendarReadFilters,
  range: { from: CivilDate; to: CivilDate } | null,
) {
  return queryOptions({
    queryKey: calendarQueryKey(filters, range),
    staleTime: STALE_TIME.moderate,
    queryFn: async (): Promise<QueryOutcome<CalendarReadData>> => {
      try {
        let tbaCount = 0;
        let totalCount: number | undefined;
        let first = true;
        const page = await readEveryPage(async (cursor) => {
          const answer = await readApi(
            calendarReadPath(filters, range, cursor),
            CalendarPageSchema,
          );
          if (first) {
            tbaCount = answer.tbaCount ?? 0;
            totalCount = answer.totalCount;
            first = false;
          }
          return { items: answer.events, nextCursor: answer.nextCursor };
        });
        return {
          kind: "data",
          value: {
            events: page.items,
            tbaCount,
            totalCount: totalCount ?? page.items.length,
          },
        };
      } catch (error) {
        if (
          error instanceof ApiError &&
          (error.status === 401 || error.status === 403)
        ) {
          return { kind: "unavailable", error };
        }
        throw error;
      }
    },
    placeholderData: (previous) =>
      previous?.kind === "data" ? previous : undefined,
  });
}
