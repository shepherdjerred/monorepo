import { queryOptions } from "@tanstack/react-query";
import type { QueryOutcome } from "@shepherdjerred/loaded";
import {
  CalendarPageSchema,
  type CalendarEvent,
} from "#shared/household/calendar.ts";
import { ApiError, readApi } from "#client/api.ts";
import { readEveryPage } from "#client/ui/use-cursor-list.ts";
import type { CivilDate } from "./dates.ts";
import { calendarReadPath, type CalendarView } from "./view.ts";

/**
 * The releases of a range of days, with the cache key they are kept under.
 * The whole range, however many answers it takes: a calendar with a hole in
 * it is wrong, not merely short.
 *
 * Home's week reads through this too, so the two pages keep one answer per
 * range and a refresh of the calendar reaches both.
 */
export function calendarRead(
  filters: Pick<CalendarView, "kind" | "status">,
  range: { from: CivilDate; to: CivilDate },
) {
  return queryOptions({
    queryKey: ["calendar", range.from, range.to, filters.kind, filters.status],
    queryFn: async (): Promise<QueryOutcome<readonly CalendarEvent[]>> => {
      try {
        const page = await readEveryPage(async (cursor) => {
          const answer = await readApi(
            calendarReadPath(filters, range, cursor),
            CalendarPageSchema,
          );
          return { items: answer.events, nextCursor: answer.nextCursor };
        });
        return { kind: "data", value: page.items };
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
