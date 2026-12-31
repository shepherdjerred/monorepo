import type { Database } from "bun:sqlite";
import { pacificCalendarDay } from "@shepherdjerred/storm-theme/seasonal-calendar";
import {
  addDays,
  currentOrNextOccurrence,
  occurrenceIn,
} from "@shepherdjerred/storm-stats/shared/next/events-dates.ts";
import {
  EVENTS_API_PATH,
  type DatedEvent,
  type EventContent,
  type EventResponse,
  type EventsResponse,
  type LiveEvent,
  type Occurrence,
} from "@shepherdjerred/storm-stats/shared/next/events.ts";
import { querySeasonalOverview } from "@shepherdjerred/storm-stats/server/queries/seasonal.ts";
import { EVENT_CONTENT } from "./events/content.ts";
import type { NextRead, NextReadRequest, NextReadResult } from "./read.ts";
import { topPlayers } from "./rules/rankings.ts";

const LEADERS = 10;

function withShop(
  event: EventContent,
  run: Omit<Occurrence, "shopUntil">,
): Occurrence {
  return { ...run, shopUntil: addDays(run.lastDate, event.shopGraceDays) };
}

function dated(event: EventContent, today: string): DatedEvent {
  return {
    ...event,
    occurrence: withShop(event, currentOrNextOccurrence(event, today)),
  };
}

/**
 * The game server's standings for runs that are on, or ended with their shop
 * still open, by today's date. An older snapshot's events are left out, so a
 * server that stopped reporting can't keep a finished event on the page.
 */
function liveEvents(db: Database, now: Date, today: string): LiveEvent[] {
  const { snapshot } = querySeasonalOverview(db, now.toISOString());
  if (snapshot === null) return [];
  return snapshot.activeEvents.flatMap((running) => {
    const event = EVENT_CONTENT.find(({ id }) => id === running.id);
    if (event === undefined) return [];
    const year = Number(running.firstDay.slice(0, 4));
    const run = withShop(event, occurrenceIn(event, year));
    if (today < run.firstDate || today > run.shopUntil) return [];
    return [
      {
        slug: event.slug,
        ...run,
        capturedAt: snapshot.capturedAt,
        activities: running.activities.map(
          ({ id, total, target, participants, leaders }) => ({
            id,
            total,
            target,
            participants,
            leaders: topPlayers(db, leaders, LEADERS),
          }),
        ),
      },
    ];
  });
}

function allEvents({ db, now }: NextReadRequest): NextReadResult {
  const today = pacificCalendarDay(now);
  const body: EventsResponse = {
    today,
    events: EVENT_CONTENT.map((event) => dated(event, today)).toSorted(
      (left, right) =>
        left.occurrence.firstDate.localeCompare(right.occurrence.firstDate),
    ),
    live: liveEvents(db, now, today),
  };
  return { status: 200, body };
}

const UNKNOWN: NextReadResult = { status: 404, error: "Unknown event" };

/**
 * One run of an event. Without a year it is the current or next run. A past
 * year has no answer, because past results aren't kept; an ended run stays
 * while its shop is open and the game server still reports it.
 */
function oneEvent({ db, now, params }: NextReadRequest): NextReadResult {
  const event = EVENT_CONTENT.find(({ slug }) => slug === params["id"]);
  if (event === undefined) return UNKNOWN;
  const today = pacificCalendarDay(now);
  const next = dated(event, today);
  const year =
    params["year"] === undefined
      ? next.occurrence.year
      : Number(params["year"]);
  const live =
    liveEvents(db, now, today).find(
      (run) => run.slug === event.slug && run.year === year,
    ) ?? null;
  if (live === null && year !== next.occurrence.year)
    return { status: 404, error: "No results are kept for that year" };
  const body: EventResponse = {
    today,
    event: { ...event, occurrence: withShop(event, occurrenceIn(event, year)) },
    live,
  };
  return { status: 200, body };
}

export const eventsReads: readonly NextRead[] = [
  { path: EVENTS_API_PATH, read: allEvents },
  { path: `${EVENTS_API_PATH}/:id`, read: oneEvent },
  { path: `${EVENTS_API_PATH}/:id/:year`, read: oneEvent },
];
