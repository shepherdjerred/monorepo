import type { Database } from "bun:sqlite";
import { pageLeaderboard } from "@shepherdjerred/storm-stats/server/queries/minigames-pages.ts";
import { topPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import {
  addCalendarDays,
  computeKdr,
  mondayOfCalendarDay,
  safePercent,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";
import type { MinigamesQuery } from "@shepherdjerred/storm-stats/shared/minigames.ts";
import type {
  CareerRow,
  SearchAndDestroy,
} from "@shepherdjerred/storm-stats/shared/next/games.ts";
import { firstKillRecord } from "./first-kill.ts";
import { loadMatches, type MatchRow } from "./matches.ts";
import {
  playerView,
  ratio,
  sum,
  totalsByPlayer,
  type ScoreLine,
  type ToPlayer,
} from "./people.ts";

type Career = Omit<
  CareerRow,
  "skinHash" | "winRate" | "kdr" | "killsPerMatch" | "accuracyPercent"
> & { readonly shotsFired: number; readonly shotsHit: number };

/**
 * Official career records, one per named person who has played since records
 * began. A person can have no detail row yet; the zeroes are what the game has
 * recorded for them.
 */
export function careerRows(db: Database): CareerRow[] {
  const toPlayer = playerView(db);
  const rows = db
    .query<Career, []>(
      `SELECT g.player_uuid AS uuid, p.name, g.rwf_matches AS matches,
              g.rwf_wins AS wins, g.rwf_losses AS losses,
              g.rwf_kills AS kills, g.rwf_deaths AS deaths,
              COALESCE(d.assists, 0) AS assists,
              COALESCE(d.best_win_streak, 0) AS bestWinStreak,
              COALESCE(d.kits_owned, 0) AS kitsOwned,
              COALESCE(d.damage_dealt, 0) AS damageDealt,
              COALESCE(d.best_killstreak, 0) AS bestKillstreak,
              COALESCE(d.arms, 0) AS arms,
              COALESCE(d.defuses, 0) AS defuses,
              COALESCE(d.explosions, 0) AS explosions,
              COALESCE(d.shots_fired, 0) AS shotsFired,
              COALESCE(d.shots_hit, 0) AS shotsHit
       FROM player_gameplay g
       JOIN players p ON p.uuid = g.player_uuid
       LEFT JOIN player_rwf_detail d ON d.player_uuid = g.player_uuid
       WHERE g.rwf_matches > 0
       ORDER BY g.rwf_wins DESC, g.rwf_kills DESC, g.rwf_matches DESC, p.name,
                g.player_uuid`,
    )
    .all();
  return topPlayers(db, rows, rows.length).map(
    ({ shotsFired, shotsHit, ...row }) => ({
      ...row,
      ...toPlayer(row),
      winRate: safePercent(row.wins, row.matches),
      kdr: computeKdr(row.kills, row.deaths),
      killsPerMatch: ratio(row.kills, row.matches),
      accuracyPercent: safePercent(shotsHit, shotsFired),
    }),
  );
}

type BestRecord = SearchAndDestroy["records"][number];

const RECORDS: readonly {
  readonly kind: BestRecord["kind"];
  readonly value: (line: ScoreLine) => number;
  readonly showsKit?: true;
}[] = [
  { kind: "kills", value: (line) => line.kills, showsKit: true },
  { kind: "damage", value: (line) => line.damage_dealt },
  { kind: "assists", value: (line) => line.assists },
  { kind: "alive", value: (line) => line.time_alive_ms },
  {
    kind: "aim",
    value: (line) =>
      line.shots_fired < 20 ? 0 : safePercent(line.shots_hit, line.shots_fired),
  },
  { kind: "abilities", value: (line) => line.ability_uses, showsKit: true },
];

/** The best single match of each kind. A tie goes to the earliest. */
function records(
  db: Database,
  lines: readonly ScoreLine[],
  toPlayer: ToPlayer,
): BestRecord[] {
  return RECORDS.flatMap(({ kind, value, showsKit }) => {
    const [best] = topPlayers(
      db,
      lines.toSorted(
        (a, b) => value(b) - value(a) || a.ended_at.localeCompare(b.ended_at),
      ),
      1,
    );
    return best === undefined || value(best) === 0
      ? []
      : [
          {
            kind,
            value: value(best),
            kit: showsKit === true ? best.kit : null,
            matchId: best.match_id,
            player: toPlayer(best),
          },
        ];
  });
}

function kitKills(
  db: Database,
  lines: readonly ScoreLine[],
  toPlayer: ToPlayer,
): SearchAndDestroy["kitKills"] {
  const withKit = lines.filter((line) => line.kit !== null);
  const kits = [...Map.groupBy(withKit, (line) => line.kit ?? "").entries()]
    .toSorted(([a, x], [b, y]) => y.length - x.length || a.localeCompare(b))
    .map(([kit]) => kit);
  const players = topPlayers(
    db,
    totalsByPlayer(withKit, (line) => line.kills),
    25,
  );
  const byPlayer = Map.groupBy(withKit, (line) => line.uuid);
  return {
    kits,
    rows: players.map((player) => {
      const own = byPlayer.get(player.uuid) ?? [];
      return {
        player: toPlayer(player),
        kills: kits.map((kit) =>
          sum(
            own.filter((line) => line.kit === kit),
            (line) => line.kills,
          ),
        ),
      };
    }),
  };
}

const LENGTH_MINUTES = [1, 2, 3, 5, 8];

function matchShapes(
  matches: readonly MatchRow[],
): Pick<SearchAndDestroy, "lengths" | "playerCounts" | "endings"> {
  const lengths = [0, 0, 0, 0, 0, 0];
  const playerCounts = [0, 0, 0, 0];
  const endings = { winner: 0, draw: 0, stopped: 0 };
  for (const match of matches) {
    const longer = LENGTH_MINUTES.findIndex(
      (minutes) => match.duration_ms < minutes * 60_000,
    );
    const length = longer === -1 ? LENGTH_MINUTES.length : longer;
    lengths[length] = (lengths[length] ?? 0) + 1;
    if (match.humans_count > 0) {
      const people = Math.min(match.humans_count, 4) - 1;
      playerCounts[people] = (playerCounts[people] ?? 0) + 1;
    }
    if (match.winner_team !== null) endings.winner += 1;
    else if (match.end_reason === "DRAW") endings.draw += 1;
    else endings.stopped += 1;
  }
  return { lengths, playerCounts, endings };
}

/** Matches in each Pacific week; a week between two without any is zero. */
function matchWeeks(matches: readonly MatchRow[]): SearchAndDestroy["weeks"] {
  const counts = new Map<string, number>();
  for (const match of matches) {
    const week = mondayOfCalendarDay(toPacificDay(match.ended_at));
    counts.set(week, (counts.get(week) ?? 0) + 1);
  }
  const weeks = [...counts.keys()].toSorted();
  const last = weeks.at(-1) ?? "";
  const all: SearchAndDestroy["weeks"] = [];
  for (
    let week = weeks[0];
    week !== undefined && week <= last;
    week = addCalendarDays(week, 7)
  )
    all.push({ week, matches: counts.get(week) ?? 0 });
  return all;
}

export function querySearchAndDestroy(
  db: Database,
  lines: readonly ScoreLine[],
  query: MinigamesQuery,
): SearchAndDestroy {
  const toPlayer = playerView(db);
  const matches = loadMatches(db);
  const board = pageLeaderboard(careerRows(db), "rwf", query, {
    score: (row) => row.wins,
  });
  return {
    matches: matches.length,
    kills: sum(lines, (line) => line.kills),
    arms: sum(lines, (line) => line.arms),
    averageDurationMs: Math.round(
      ratio(
        sum(matches, (match) => match.duration_ms),
        matches.length,
      ),
    ),
    board: { rows: board.rows, page: board.meta },
    players: topPlayers(
      db,
      totalsByPlayer(lines, () => 1),
      lines.length,
    ).map((player) => toPlayer(player)),
    records: records(db, lines, toPlayer),
    kitKills: kitKills(db, lines, toPlayer),
    ...matchShapes(matches),
    firstKill: firstKillRecord(db),
    weeks: matchWeeks(matches),
  };
}
