import type { Database } from "bun:sqlite";
import { countedPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import { parseNumberRecordJson } from "@shepherdjerred/storm-stats/server/schema.ts";
import {
  ADVANCEMENT_TABS,
  AdvancementTabSchema,
} from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import type { UnlocksResponse } from "@shepherdjerred/storm-stats/shared/next/adventure.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";
import { byCount, people } from "./people.ts";
import {
  opensTab,
  revealsPlace,
} from "@shepherdjerred/storm-stats/server/queries/overview/places.ts";

const LATEST_LISTED = 20;

type Totals = {
  uuid: string;
  name: string;
  total: number;
  storm: number;
  groups: string;
};

type Event = {
  id: string;
  at: string;
  uuid: string;
  name: string;
  key: string;
  tab: string;
  title: string;
};

/** One person's unlocks in a row on one day are one line: the newest, and how many more. */
function runs(events: readonly Event[]) {
  const found: { event: Event; more: number }[] = [];
  for (const event of events) {
    const last = found.at(-1);
    if (
      last !== undefined &&
      last.event.uuid === event.uuid &&
      toPacificDay(last.event.at) === toPacificDay(event.at)
    )
      last.more += 1;
    else found.push({ event, more: 0 });
  }
  return found;
}

export function queryUnlocks(db: Database): UnlocksResponse {
  const who = people(db);
  const totals = countedPlayers(
    db
      .query<Totals, []>(
        `SELECT p.uuid, p.name,
                g.advancements_storm_count + g.advancements_vanilla_count AS total,
                g.advancements_storm_count AS storm,
                g.advancements_by_tab_json AS groups
         FROM player_progression AS g
         JOIN players AS p ON p.uuid = g.player_uuid`,
      )
      .all(),
  ).filter(({ total }) => total > 0);
  const byTab = totals.map((row) => parseNumberRecordJson(row.groups));
  const ranked = totals.toSorted(
    byCount(
      (row) => row.total,
      (row) => row.storm,
    ),
  );
  const [best] = who.top(ranked, 1);
  const events = db
    .query<Event, []>(
      `SELECT event_id AS id, occurred_at AS at, player_uuid AS uuid,
              player_name AS name, advancement_key AS key, tab, title
       FROM advancement_events
       WHERE namespace = 'thestorm' AND ${sinceStatsStart("occurred_at")}
       ORDER BY occurred_at DESC, event_id`,
    )
    .all()
    .filter(({ key }) => !revealsPlace(key) && !opensTab(key));
  return {
    total: totals.reduce((sum, row) => sum + row.total, 0),
    players: totals.length,
    top:
      best === undefined
        ? null
        : { player: who.player(best), count: best.total },
    groups: ADVANCEMENT_TABS.map((tab) => ({
      tab,
      count: byTab.reduce((sum, groups) => sum + (groups[tab] ?? 0), 0),
    }))
      .filter((group) => group.count > 0)
      .toSorted((a, b) => b.count - a.count || a.tab.localeCompare(b.tab)),
    latest: runs(who.named(events))
      .slice(0, LATEST_LISTED)
      .map(({ event, more }) => ({
        id: event.id,
        at: event.at,
        player: who.player(event),
        tab: AdvancementTabSchema.parse(event.tab),
        title: event.title,
        more,
      })),
  };
}
