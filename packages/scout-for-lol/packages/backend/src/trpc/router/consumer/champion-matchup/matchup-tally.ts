import type { RiotMatchId } from "@scout-for-lol/domain/identity/brands.ts";
import type { PersonId } from "@scout-for-lol/data";
import type { LaneResultReadRow } from "#src/report-lake/lane-results/lane-result-columns.ts";
import {
  addAheadAt15,
  emptyAheadAt15,
  laneStanding,
  type AheadAt15,
  type LaneStanding,
} from "#src/reports/lanes/ahead-at-15.ts";
import type { ChampionPagePerson } from "#src/trpc/router/consumer/consumer-champion-people.ts";

/** The newest viewer games the page lists. */
export const MATCHUP_RECENT_GAMES = 10;

/** A record in the matchup, with the game count every figure rests on. */
export type MatchupTally = {
  games: number;
  wins: number;
  ahead15: AheadAt15;
};

export type MatchupRecentGame = {
  matchId: RiotMatchId;
  /** The player row that owns the account in the game: the Match page opens for it. */
  playerId: PersonId;
  win: boolean;
  playedAtMs: number;
  kills: number;
  deaths: number;
  assists: number;
  /** `null` when the game has no 15:00 checkpoint. */
  at15: LaneStanding | null;
  /** `null` where no ranked change is recorded. */
  lpDelta: number | null;
};

/** One person's game in the matchup, counted once however many accounts they have. */
export type MatchupGame = {
  isViewer: boolean;
  /** The player row that tracks the account the game was played on. */
  playerId: PersonId;
  row: LaneResultReadRow;
};

/** The player row that tracks the account a game was played on. */
function owningPlayerId(
  person: ChampionPagePerson,
  row: LaneResultReadRow,
): PersonId {
  const playerId =
    row.puuid === null ? undefined : person.playerIdByPuuid.get(row.puuid);
  if (playerId === undefined) {
    throw new Error("Champion matchup game has no player row for its account");
  }
  return playerId;
}

/**
 * Attribute lane rows to people. A person's accounts are one person, so a game
 * two of their accounts were both in counts once; an account the viewer and
 * another tracked person share belongs to the viewer; a row for an account
 * nobody on the page owns is a broken contract, not data to skip.
 */
export function attributeMatchupGames(
  rows: readonly LaneResultReadRow[],
  people: readonly ChampionPagePerson[],
): MatchupGame[] {
  // The same account can be tracked by two people in different servers; the
  // viewer's own entry owns it, so their games never turn into a friend's.
  const personByPuuid = new Map<string, ChampionPagePerson>();
  for (const person of people) {
    for (const puuid of person.puuids) {
      if (personByPuuid.get(puuid)?.isViewer !== true) {
        personByPuuid.set(puuid, person);
      }
    }
  }
  const seen = new Set<string>();
  const games: MatchupGame[] = [];
  for (const row of rows) {
    const person =
      row.puuid === null ? undefined : personByPuuid.get(row.puuid);
    if (person === undefined) {
      throw new Error("Champion matchup returned an unrequested player");
    }
    const key = `${person.playerId.toString()}:${row.match_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    games.push({
      isViewer: person.isViewer,
      playerId: owningPlayerId(person, row),
      row,
    });
  }
  return games;
}

export function tallyMatchupGames(games: readonly MatchupGame[]): MatchupTally {
  const tally: MatchupTally = {
    games: 0,
    wins: 0,
    ahead15: emptyAheadAt15(),
  };
  for (const { row } of games) {
    tally.games += 1;
    if (row.win) tally.wins += 1;
    addAheadAt15(tally.ahead15, row);
  }
  return tally;
}

/** Games and wins among the games that stood one way at 15:00. */
export type StandingTally = { games: number; wins: number };

/**
 * How the games ended by where the laner stood at 15:00: ahead, even or
 * behind. A game with no checkpoint is in none of them, so the three add up to
 * `ahead15.games`, never to the matchup's games.
 */
export type LaneSplit = Record<LaneStanding, StandingTally>;

export function splitMatchupLane(games: readonly MatchupGame[]): LaneSplit {
  const split: LaneSplit = {
    ahead: { games: 0, wins: 0 },
    even: { games: 0, wins: 0 },
    behind: { games: 0, wins: 0 },
  };
  for (const { row } of games) {
    const standing = laneStanding(row);
    if (standing === null) continue;
    split[standing].games += 1;
    if (row.win) split[standing].wins += 1;
  }
  return split;
}
