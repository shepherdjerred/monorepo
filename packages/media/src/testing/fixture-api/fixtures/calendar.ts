import type { z } from "zod";
import { groupBingeDrops } from "#domain/calendar/binge-group.ts";
import {
  CalendarCursorSchema,
  CalendarQuerySchema,
  type CalendarEvent,
  type CalendarPageSchema,
  type CalendarQuery,
} from "#shared/household/calendar.ts";
import type { FixtureScenario } from "#testing/fixture-api/scenario.ts";
import { RAW_CALENDAR_EVENTS } from "./calendar-seeds.ts";

type CalendarPage = z.input<typeof CalendarPageSchema>;

function matchesKind(
  event: CalendarEvent,
  kind: CalendarQuery["kind"],
): boolean {
  if (kind === "all") return true;
  if (kind === "movie") {
    return (
      event.kind === "theatrical" ||
      event.kind === "digital" ||
      event.kind === "physical"
    );
  }
  if (kind === "series" || kind === "episode") {
    return event.kind === "episode" || event.kind === "binge_drop";
  }
  return event.kind === kind;
}

function matchesStatus(
  event: CalendarEvent,
  status: CalendarQuery["status"],
): boolean {
  if (status === "all") return true;
  return (status === "available") === (event.availability === "available");
}

function sortCalendarEvents(events: readonly CalendarEvent[]): CalendarEvent[] {
  return [...events].sort((left, right) => {
    if (left.date !== right.date) {
      if (left.date === null) return 1;
      return right.date === null ? -1 : left.date.localeCompare(right.date);
    }
    return left.id.localeCompare(right.id);
  });
}

/**
 * Filter, binge-group, count TBA, and paginate calendar fixtures identically to
 * the PostgreSQL query layer.
 */
export function calendarPage(
  parameters: URLSearchParams,
  scenario: FixtureScenario,
): CalendarPage {
  const query = CalendarQuerySchema.parse(Object.fromEntries(parameters));
  const known = scenario === "new-household" ? [] : RAW_CALENDAR_EVENTS;

  const tbaMatching = sortCalendarEvents(
    known.filter(
      (event) =>
        event.date === null &&
        event.availability !== "available" &&
        (event.kind !== "episode" || event.seasonNumber !== 0) &&
        matchesKind(event, query.kind) &&
        matchesStatus(event, query.status),
    ),
  );

  const datedMatching = sortCalendarEvents(
    groupBingeDrops(
      known.filter(
        (event) =>
          event.date !== null &&
          query.from !== undefined &&
          query.to !== undefined &&
          event.date >= query.from &&
          event.date <= query.to &&
          (query.includeOwned ||
            query.status === "available" ||
            event.availability !== "available") &&
          matchesKind(event, query.kind) &&
          matchesStatus(event, query.status),
      ),
    ),
  );

  const matching = query.view === "tba" ? tbaMatching : datedMatching;
  let start = query.offset ?? 0;
  if (query.cursor !== null) {
    const after = CalendarCursorSchema.parse(JSON.parse(query.cursor));
    const position = matching.findIndex((event) => event.id === after.id);
    if (position === -1) {
      throw new Error(`Calendar cursor names an unknown release ${after.id}`);
    }
    start = position + 1;
  }

  const events = matching.slice(start, start + query.limit);
  const last = events.at(-1);
  const hasMore = start + query.limit < matching.length;
  return {
    events,
    nextCursor:
      last !== undefined && hasMore
        ? JSON.stringify({ date: last.date, id: last.id })
        : null,
    totalCount: matching.length,
    hasMore,
    tbaCount: tbaMatching.length,
  };
}
