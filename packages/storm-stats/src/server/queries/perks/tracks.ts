import type { Database } from "bun:sqlite";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import { publicFlows } from "@shepherdjerred/storm-stats/server/queries/economy-history.ts";
import {
  addCalendarDays,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";
import type { EconomyFlowSnapshot } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import {
  PerkTracksResponseSchema,
  type PerkTracksResponse,
  type TrackHolder,
} from "@shepherdjerred/storm-stats/shared/next/perks/tracks-api.ts";
import { loadPerkPeople, type PerkPerson } from "./people.ts";

const SPEND_DAYS = 14;

function levelsOf({ tracks }: PerkPerson): TrackHolder["levels"] {
  return {
    shopkeeper: tracks["shopkeeper"] ?? 0,
    mechanic: tracks["mechanic"] ?? 0,
    spellcaster: tracks["spellcaster"] ?? 0,
    governor: tracks["governor"] ?? 0,
  };
}

const total = (levels: TrackHolder["levels"]) =>
  Object.values(levels).reduce((sum, level) => sum + level, 0);

function loadSpend(db: Database, now: Date): PerkTracksResponse["spend"] {
  const flows = publicFlows(
    db
      .query<EconomyFlowSnapshot, []>(
        `SELECT day, reason, inflows, outflows, net FROM economy_daily_flows
         WHERE ${sinceStatsStart("day")}`,
      )
      .all(),
  ).filter(({ reason }) => reason === "tracks");
  if (flows.length === 0) return { days: [], total: 0 };
  const spent = new Map(flows.map((flow) => [flow.day, -flow.net]));
  const today = toPacificDay(now);
  return {
    days: Array.from({ length: SPEND_DAYS }, (_, index) => {
      const day = addCalendarDays(today, index - SPEND_DAYS);
      return { day, spent: spent.get(day) ?? 0 };
    }),
    total: flows.reduce((sum, { net }) => sum - net, 0),
  };
}

export function loadPerkTracks(db: Database, now: Date): PerkTracksResponse {
  const primary = new Map(
    db
      .query<{ uuid: string; track: string | null }, []>(
        "SELECT player_uuid AS uuid, primary_track AS track FROM player_progression",
      )
      .all()
      .map(({ uuid, track }) => [uuid, track]),
  );
  const players = loadPerkPeople(db)
    .map((person) => ({
      player: person.player,
      primary: primary.get(person.player.uuid) ?? null,
      levels: levelsOf(person),
    }))
    .filter(({ levels }) => total(levels) > 0)
    .toSorted((a, b) => total(b.levels) - total(a.levels));
  return PerkTracksResponseSchema.parse({
    players,
    spend: loadSpend(db, now),
  });
}
