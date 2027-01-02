import type { Database } from "bun:sqlite";
import type { PlayerPageRivals } from "@shepherdjerred/storm-stats/shared/next/players-rivals.ts";
import { topPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { RECORDS_BEGAN_AT } from "@shepherdjerred/storm-stats/server/next/rules/records-began.ts";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import type { PlayerRow } from "@shepherdjerred/storm-stats/server/schema.ts";
import {
  addCalendarDays,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";

const SHOWN = 3;
/** Pacific days of shared time counted, today included. */
const TOGETHER_DAYS = 30;
const HOUR_MS = 3_600_000;
/** The game server's largest reporting period, so no interval is longer. */
const LONGEST_INTERVAL_MS = HOUR_MS;

/**
 * Time that counts as playing, from the Pacific day `since` on: not away, not at
 * Spawn (the `world` world, where people stand around), and outside the arenas
 * and Search and Destroy, where the others may be opponents or in a lobby.
 */
function playingFrom(since: "?2" | "?4"): string {
  return `pacific_day >= ${since} AND active_ms > 0
    AND mode IN ('survival', 'creative') AND world NOT IN ('world', 'other')
    AND ${sinceStatsStart("started_at")}`;
}

/** `?1` is the viewed player, who has to have the setting on as well. */
const OPTED_IN = `SELECT player_uuid FROM shared_play_optins
  WHERE player_uuid <> ?1
  AND EXISTS (SELECT 1 FROM shared_play_optins WHERE player_uuid = ?1)`;

type Person = {
  readonly uuid: string;
  readonly name: string;
  readonly skinHash: string | null;
};

const PEOPLE = `SELECT uuid, name, skin_texture_hash AS skinHash FROM players
  WHERE uuid IN (SELECT value FROM json_each(?1))`;

/** The best `SHOWN` of the scores that belong to a listed player. */
function listed<T>(
  db: Database,
  scores: ReadonlyMap<string, T>,
  compare: (a: T, b: T) => number,
): (Person & { readonly score: T })[] {
  if (scores.size === 0) return [];
  const people = db
    .query<Person, [string]>(PEOPLE)
    .all(JSON.stringify([...scores.keys()]))
    .flatMap((person) => {
      const score = scores.get(person.uuid);
      return score === undefined ? [] : [{ ...person, score }];
    })
    .toSorted(
      (a, b) =>
        compare(a.score, b.score) ||
        a.name.localeCompare(b.name) ||
        a.uuid.localeCompare(b.uuid),
    );
  return topPlayers(db, people, SHOWN);
}

type Score = { readonly wins: number; readonly losses: number };

/** Each half of the union has an index. Bots are not rivals. */
const FIGHTS = `
  SELECT other, SUM(won) AS wins, SUM(1 - won) AS losses FROM (
    SELECT victim_uuid AS other, 1 AS won FROM rwf_kills
    WHERE killer_uuid = ?1 AND killer_kind = 'player'
      AND occurred_at >= '${RECORDS_BEGAN_AT}'
    UNION ALL
    SELECT killer_uuid, 0 FROM rwf_kills
    WHERE victim_uuid = ?1 AND killer_kind = 'player'
      AND occurred_at >= '${RECORDS_BEGAN_AT}'
  )
  WHERE other IN (${OPTED_IN})
  GROUP BY other`;

function rivals(db: Database, uuid: string): PlayerPageRivals["rivals"] {
  const scores = new Map<string, Score>(
    db
      .query<Score & { other: string }, [string]>(FIGHTS)
      .all(uuid)
      .map(({ other, wins, losses }) => [other, { wins, losses }]),
  );
  return listed(
    db,
    scores,
    (a, b) => b.wins + b.losses - (a.wins + a.losses),
  ).map(({ score, ...person }) => ({ ...person, ...score }));
}

type Stretch = { readonly place: string; start: number; end: number };
type Interval = {
  readonly player: string;
  readonly place: string;
  readonly startedAt: string;
  readonly endedAt: string;
};

const PLACE = `world || ':' || mode AS place, started_at AS startedAt,
  ended_at AS endedAt`;

/** The viewed player's time, with back-to-back intervals joined. */
function ownStretches(db: Database, uuid: string, since: string): Stretch[] {
  const rows = db
    .query<Omit<Interval, "player">, [string, string]>(
      `SELECT ${PLACE} FROM session_intervals
       WHERE player_uuid = ?1 AND ${playingFrom("?2")} ORDER BY started_at`,
    )
    .iterate(uuid, since);
  const stretches: Stretch[] = [];
  for (const row of rows) {
    const start = Date.parse(row.startedAt);
    const end = Date.parse(row.endedAt);
    const last = stretches.at(-1);
    if (last?.place === row.place && start <= last.end)
      last.end = Math.max(last.end, end);
    else stretches.push({ place: row.place, start, end });
  }
  return stretches;
}

/**
 * The start times an overlapping interval can have, as spans that don't
 * overlap each other, so no row is read twice.
 */
function searchSpans(stretches: readonly Stretch[]) {
  const spans: { from: number; to: number }[] = [];
  for (const { start, end } of stretches) {
    const from = start - LONGEST_INTERVAL_MS;
    const last = spans.at(-1);
    if (last !== undefined && from <= last.to) last.to = Math.max(last.to, end);
    else spans.push({ from, to: end });
  }
  return spans;
}

type Shared = {
  readonly stretches: readonly Stretch[];
  readonly totals: Map<string, number>;
  /** The first stretch a later interval can still overlap. */
  first: number;
};

/** Adds what one interval shares with the stretches to its player's total. */
function addOverlap(shared: Shared, row: Interval): void {
  const { stretches, totals } = shared;
  const start = Date.parse(row.startedAt);
  const end = Date.parse(row.endedAt);
  // Rows come in start order, so a stretch over before this one stays over.
  while ((stretches[shared.first]?.end ?? Infinity) <= start) shared.first += 1;
  for (let index = shared.first; index < stretches.length; index += 1) {
    const mine = stretches[index];
    if (mine === undefined || mine.start >= end) break;
    const overlap = Math.min(end, mine.end) - Math.max(start, mine.start);
    if (mine.place === row.place && overlap > 0)
      totals.set(row.player, (totals.get(row.player) ?? 0) + overlap);
  }
}

/** Milliseconds each opted-in player shared with the stretches. */
function sharedTime(
  db: Database,
  uuid: string,
  since: string,
): Map<string, number> {
  const stretches = ownStretches(db, uuid, since);
  const others = db.query<Interval, [string, string, string, string]>(
    `SELECT player_uuid AS player, ${PLACE}
     FROM session_intervals INDEXED BY idx_intervals_started
     WHERE started_at >= ?2 AND started_at < ?3 AND ${playingFrom("?4")}
       AND player_uuid <> ?1
       AND EXISTS (SELECT 1 FROM shared_play_optins AS opted
                   WHERE opted.player_uuid = session_intervals.player_uuid)
     ORDER BY started_at`,
  );
  const shared: Shared = { stretches, totals: new Map(), first: 0 };
  for (const { from, to } of searchSpans(stretches)) {
    const rows = others.iterate(
      uuid,
      new Date(from).toISOString(),
      new Date(to).toISOString(),
      since,
    );
    for (const row of rows) addOverlap(shared, row);
  }
  return shared.totals;
}

function playsMost(
  db: Database,
  uuid: string,
  now: Date,
): PlayerPageRivals["playsMost"] {
  // Nobody else opted in, or not this player: read no sessions at all. The
  // interval query relies on this for the viewed player's own setting, since
  // listing everyone opted in again for each span costs far more.
  if (db.query<object, [string]>(`${OPTED_IN} LIMIT 1`).get(uuid) === null)
    return [];
  const since = addCalendarDays(toPacificDay(now), 1 - TOGETHER_DAYS);
  const hours = new Map(
    [...sharedTime(db, uuid, since)].flatMap(
      ([other, ms]): [string, number][] => {
        const rounded = Math.round(ms / HOUR_MS);
        return rounded > 0 ? [[other, rounded]] : [];
      },
    ),
  );
  return listed(db, hours, (a, b) => b - a).map(({ score, ...person }) => ({
    ...person,
    hours: score,
  }));
}

/**
 * Both lists for one player's page, read fresh each time so turning the setting
 * off counts at once.
 */
export function queryPageRivals(
  db: Database,
  player: PlayerRow,
  now: Date,
): PlayerPageRivals {
  const listedSubject = topPlayers(db, [player], 1).length > 0;
  return {
    since: RECORDS_BEGAN_AT,
    rivals: listedSubject ? rivals(db, player.uuid) : [],
    playsMost: listedSubject ? playsMost(db, player.uuid, now) : [],
  };
}
