import { formatCalendarDayLabel } from "@shepherdjerred/storm-stats/shared/format/format.ts";
import type { Database } from "bun:sqlite";
import { inWords } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { daysAgo } from "@shepherdjerred/storm-stats/server/queries/overview/days.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";
import type { HighlightSource } from "./candidate.ts";

const DAYS = 7;
/** With fewer kills than this every match looks close. */
const LEAST_KILLS = 4;

type Match = { id: string; map: string; at: string; winner: string };

function teamKills(db: Database, matchId: string) {
  return db
    .query<{ team: string; kills: number }, [string]>(
      `SELECT team, SUM(kills) AS kills FROM rwf_match_players
       WHERE match_id = ? GROUP BY team`,
    )
    .all(matchId);
}

/** The latest match with people in it whose teams ended a kill apart or less. */
export const matchHighlight: HighlightSource = (db, now) => {
  const matches = db
    .query<Match, [string]>(
      `SELECT match_id AS id, map_id AS map, ended_at AS at,
              winner_team AS winner
       FROM rwf_matches
       WHERE ended_at >= ? AND winner_team IS NOT NULL AND humans_count > 0
       ORDER BY ended_at DESC, match_id`,
    )
    .all(daysAgo(now, DAYS));
  for (const match of matches) {
    const teams = teamKills(db, match.id);
    const won = teams.find(({ team }) => team === match.winner);
    const lost = teams.find(({ team }) => team !== match.winner);
    if (won === undefined || lost === undefined || teams.length !== 2) continue;
    const apart = Math.abs(won.kills - lost.kills);
    if (apart > 1 || won.kills + lost.kills < LEAST_KILLS) continue;
    const day = toPacificDay(match.at);
    const winner = inWords(won.team.toLowerCase());
    return {
      kind: "match",
      day,
      highlight: {
        id: `match ${match.id}`,
        title: `A close match on ${inWords(match.map)}`,
        text: `${winner} won on ${formatCalendarDayLabel(day)}; kills finished ${String(won.kills)} to ${String(lost.kills)}.`,
        href: `/games?match=${encodeURIComponent(match.id)}#search-and-destroy`,
        action: "See the match",
        player: null,
        backdrop: { kind: "season" },
        item: null,
      },
    };
  }
  return null;
};
