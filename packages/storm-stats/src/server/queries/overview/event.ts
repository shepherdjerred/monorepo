import type { Database } from "bun:sqlite";
import type { OverviewEventResponse } from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import { querySeasonalOverview } from "@shepherdjerred/storm-stats/server/queries/seasonal.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";
import { playerLookup } from "./people.ts";

const LEADERS = 3;

/** The events running today, and the one after. */
export function loadOverviewEvent(
  db: Database,
  now: Date,
): OverviewEventResponse {
  const { snapshot } = querySeasonalOverview(db, now.toISOString());
  const today = toPacificDay(now);
  const playerOf = playerLookup(db);
  const next = snapshot?.upcomingEvents
    .filter(({ firstDay }) => firstDay > today)
    .toSorted((a, b) => a.firstDay.localeCompare(b.firstDay))[0];
  return {
    // The game still sends an ended event during its grace period, and a
    // snapshot it stopped sending must not keep one running.
    events: (snapshot?.activeEvents ?? [])
      .filter((event) => event.lastDay >= today)
      .map((event) => ({
        id: event.id,
        title: event.title,
        lastDay: event.lastDay,
        activities: event.activities.map((activity) => ({
          id: activity.id,
          name: activity.name,
          kind: activity.kind,
          total: activity.total,
          target: activity.target,
          participants: activity.participants,
          leaders: activity.leaders
            .flatMap(({ uuid, value }) => {
              const player = playerOf(uuid);
              return player === null ? [] : [{ ...player, value }];
            })
            .slice(0, LEADERS),
        })),
      })),
    next:
      next === undefined
        ? null
        : {
            title: next.title,
            firstDay: next.firstDay,
            lastDay: next.lastDay,
          },
  };
}
