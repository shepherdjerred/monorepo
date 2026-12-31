/** Made-up detail events: what the plugin sends beyond sessions and combat. */
import type { IngestEvent } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import {
  DAY_MS,
  addCalendarDays,
  mondayOfCalendarDay,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";
import { DEMO_TOWNS_V3 } from "./domains-catalog.ts";
import { buildDemoRecipeEvents } from "./recipes.ts";
import { buildDemoShopEvents } from "./shops.ts";
import { buildDemoSurvivalRuns } from "./survival.ts";
import { deterministicUuid } from "./profiles.ts";
import { buildDemoTravelEvents } from "./travel.ts";

const townId = (index: number) => deterministicUuid("70170000", index + 1);

/** Weekly visitors, newest week first; 0 is a week too quiet to be sent. */
const VISITS = [
  [21, 17, 0, 9, 6],
  [12, 8, 11, 0, 0],
  [6, 0, 0, 5, 0],
] as const;

function buildDetailEvents(
  nowMs: number,
  nextEventId: () => string,
): IngestEvent[] {
  const occurredAt = new Date(nowMs).toISOString();
  const trackedSince = new Date(nowMs - 45 * DAY_MS).toISOString();
  const thisWeek = mondayOfCalendarDay(toPacificDay(nowMs));
  const towns = DEMO_TOWNS_V3.flatMap(({ name, kind }, index) =>
    kind === "heritage" ? [] : [{ townId: townId(index), name, kind }],
  );
  const visited = towns.filter(({ kind }) => kind === "town");
  return [
    {
      type: "town_details",
      eventId: nextEventId(),
      occurredAt,
      towns: towns.map((town) => ({ ...town, members: [], land: [] })),
      nations: [],
      joinsSince: null,
    },
    ...[0, 1, 2, 3, 4].map((week): IngestEvent => ({
      type: "town_visits",
      eventId: nextEventId(),
      occurredAt,
      weekStart: addCalendarDays(thisWeek, -7 * (week + 1)),
      trackedSince,
      towns: VISITS.flatMap((counts, index) => {
        const town = visited[index];
        const visitors = counts[week] ?? 0;
        return town === undefined || visitors === 0
          ? []
          : [{ townId: town.townId, visitors }];
      }),
    })),
  ];
}

/** What is sent after the main batch: journeys between worlds, then details. */
export function buildDemoLaterEvents(
  input: Parameters<typeof buildDemoTravelEvents>[0],
): IngestEvent[] {
  return [
    ...buildDemoTravelEvents(input),
    ...buildDemoRecipeEvents(input.nowMs, input.nextEventId),
    ...buildDetailEvents(input.nowMs, input.nextEventId),
    ...buildDemoShopEvents(input.nowMs, input.nextEventId),
    ...buildDemoSurvivalRuns(input.nowMs, input.nextEventId),
  ];
}
