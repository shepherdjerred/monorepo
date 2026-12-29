import { hashKey, queryOptions, type QueryClient } from "@tanstack/react-query";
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

const CALENDAR_QUERY_KEY = ["calendar"] as const;
/**
 * Session-scoped library access denial cached in TanStack Query so
 * `SessionBoundary.publish` clears it with every other non-`me` query.
 */
const LIBRARY_ACCESS_DENIAL_KEY = ["calendar-access"] as const;

function recordLibraryAccessDenial(
  client: QueryClient,
  error: ApiError,
): QueryOutcome<CalendarReadData> {
  const outcome: QueryOutcome<CalendarReadData> = {
    kind: "unavailable",
    error,
  };
  client.setQueryDefaults(LIBRARY_ACCESS_DENIAL_KEY, { gcTime: Infinity });
  client.setQueryData<ApiError>(LIBRARY_ACCESS_DENIAL_KEY, error);
  client.setQueriesData<QueryOutcome<CalendarReadData>>(
    { queryKey: CALENDAR_QUERY_KEY },
    outcome,
  );
  return outcome;
}

function holdCachedDenial(
  client: QueryClient,
  queryKey: readonly unknown[],
): void {
  const cachedDenial = client.getQueryData<ApiError>(LIBRARY_ACCESS_DENIAL_KEY);
  if (cachedDenial === undefined) return;
  const outcome: QueryOutcome<CalendarReadData> = {
    kind: "unavailable",
    error: cachedDenial,
  };
  client.setQueryData<QueryOutcome<CalendarReadData>>(queryKey, outcome);
}

function clearLibraryAccessDenial(
  client: QueryClient,
  recoveredKey: readonly unknown[],
): void {
  const recoveredHash = hashKey(recoveredKey);
  const hadDenial =
    client.getQueryData<ApiError>(LIBRARY_ACCESS_DENIAL_KEY) !== undefined;
  const denied = client
    .getQueryCache()
    .findAll({ queryKey: CALENDAR_QUERY_KEY })
    .filter((query) => {
      if (query.queryHash === recoveredHash) return false;
      return (
        client.getQueryData<QueryOutcome<CalendarReadData>>(query.queryKey)
          ?.kind === "unavailable"
      );
    });
  if (!hadDenial && denied.length === 0) return;
  client.removeQueries({ queryKey: LIBRARY_ACCESS_DENIAL_KEY, exact: true });
  for (const query of denied) {
    if (query.getObserversCount() === 0) {
      client.removeQueries({ queryKey: query.queryKey, exact: true });
    } else {
      void client.resetQueries({ queryKey: query.queryKey, exact: true });
    }
  }
  void client.invalidateQueries({
    queryKey: CALENDAR_QUERY_KEY,
    predicate: (query) => query.queryHash !== recoveredHash,
  });
}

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

async function readCalendarRange(
  filters: CalendarReadFilters,
  range: { from: CivilDate; to: CivilDate } | null,
): Promise<CalendarReadData> {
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
    events: page.items,
    tbaCount,
    totalCount: totalCount ?? page.items.length,
  };
}

/**
 * The releases of a range of days (or the TBA queue), with the cache key
 * they are kept under. Reads every page so the calendar never has a hole.
 *
 * Home's week reads through this too, so the two pages share one cached
 * answer per range and a refresh or access denial reaches both.
 */
export function calendarRead(
  filters: CalendarReadFilters,
  range: { from: CivilDate; to: CivilDate } | null,
) {
  return queryOptions({
    queryKey: calendarQueryKey(filters, range),
    staleTime: STALE_TIME.moderate,
    queryFn: async ({
      client,
      queryKey,
    }): Promise<QueryOutcome<CalendarReadData>> => {
      try {
        const value = await readCalendarRange(filters, range);
        clearLibraryAccessDenial(client, queryKey);
        return { kind: "data", value };
      } catch (error) {
        if (error instanceof Error && error.name === "SessionChangedError") {
          throw error;
        }
        if (
          error instanceof ApiError &&
          (error.status === 401 || error.status === 403)
        ) {
          return recordLibraryAccessDenial(client, error);
        }
        holdCachedDenial(client, queryKey);
        throw error;
      }
    },
    placeholderData: (previous) =>
      previous?.kind === "data" ? previous : undefined,
  });
}
