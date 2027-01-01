import {
  comparePersonIds,
  type PersonId,
  isArenaQueueOrMode,
  type DiscordGuildId,
  type Rank,
  type RiotMatchId,
} from "@scout-for-lol/data";
import { runOfSameResult } from "#src/lib/player-profile/roster.ts";
import type { RosterGameRow } from "#src/reports/duckdb/consumer/pages/roster-lake-reads.ts";
import type { HomePerson } from "#src/trpc/router/consumer/home/home-people.ts";
import type { RankMove } from "#src/trpc/router/consumer/home/home-ranks.ts";

export const HOME_FEED_DAYS = 7;
export const HOME_FEED_LINES = 50;
/** A win streak is a line of its own from this many games. */
export const HOME_STREAK_MIN_GAMES = 5;
const DAY_MS = 86_400_000;
const PENTAKILL = 5;

type Who = {
  playerId: PersonId;
  alias: string;
  /** The viewer's servers the person is in; the page's server chips filter on it. */
  guildIds: DiscordGuildId[];
};

export type HomeFeedItem =
  | (Who & {
      kind: "game";
      at: number;
      matchId: RiotMatchId;
      win: boolean;
      championId: number;
      championName: string;
      queueId: number;
      kills: number;
      deaths: number;
      assists: number;
      /** The viewer was in this game, on the same side. */
      withYou: boolean;
    })
  | (Who & {
      kind: "pentakill";
      at: number;
      matchId: RiotMatchId;
      championId: number;
      championName: string;
    })
  | (Who & {
      kind: "streak";
      /** The time of the newest game in the streak. */
      at: number;
      games: number;
      atLeast: boolean;
    })
  | (Who & { kind: "rankUp"; at: number; queue: "solo" | "flex"; rank: Rank });

const KIND_ORDER: Record<HomeFeedItem["kind"], number> = {
  pentakill: 0,
  rankUp: 1,
  streak: 2,
  game: 3,
};

function sameSide(left: RosterGameRow, right: RosterGameRow): boolean {
  return isArenaQueueOrMode(left.queue_id, left.game_mode)
    ? left.player_subteam_id !== null &&
        left.player_subteam_id === right.player_subteam_id
    : left.team_id === right.team_id;
}

type GameLineContext = {
  viewerGames: ReadonlyMap<RiotMatchId, RosterGameRow>;
  folded: ReadonlySet<RiotMatchId> | undefined;
};

/**
 * `folded` holds the matches of the person's win streak. Their plain win lines
 * are folded into the one streak line; a win with the viewer stays, because
 * that line is social.
 */
function gameLines(
  person: HomePerson,
  who: Who,
  sinceMs: number,
  { viewerGames, folded }: GameLineContext,
): HomeFeedItem[] {
  return person.games
    .filter((game) => game.game_creation_ms >= sinceMs)
    .flatMap((game): HomeFeedItem[] => {
      const common = {
        ...who,
        at: game.game_creation_ms,
        matchId: game.match_id,
        championId: game.champion_id,
        championName: game.champion_name,
      };
      if (game.largest_multi_kill >= PENTAKILL) {
        return [{ kind: "pentakill", ...common }];
      }
      const viewerGame = viewerGames.get(game.match_id);
      const withYou = viewerGame !== undefined && sameSide(game, viewerGame);
      const streakWin = game.win && folded?.has(game.match_id) === true;
      if (streakWin && !withYou) return [];
      return [
        {
          kind: "game",
          ...common,
          win: game.win,
          queueId: game.queue_id,
          kills: game.kills,
          deaths: game.deaths,
          assists: game.assists,
          withYou,
        },
      ];
    });
}

type WinStreak = {
  line: HomeFeedItem;
  /** The matches the streak is made of, which its line stands in for. */
  matchIds: ReadonlySet<RiotMatchId>;
};

/**
 * The streak is read from the games the page holds in full for the person: the
 * week's games and the newest form-window games before them, so it is as long
 * as the history says. Each account's history is held back to its own limit,
 * so a person with several accounts is read only back to the newest of those
 * limits (`completeSinceMs`); older games may have gaps, and a run through a
 * gap could over-count. Its line reports that whole run; the feed folds the
 * wins of it that fall inside the week, which are the only ones it shows.
 * `atLeast` is true when the run is all the whole history and the history may
 * continue past it.
 */
function winStreak(
  person: HomePerson,
  who: Who,
  sinceMs: number,
): WinStreak | null {
  const newest = person.games[0];
  if (newest === undefined || newest.game_creation_ms < sinceMs) return null;
  const floorMs = person.completeSinceMs ?? Number.NEGATIVE_INFINITY;
  const whole = person.games.filter((game) => game.game_creation_ms >= floorMs);
  const streak = runOfSameResult(whole);
  if (streak?.result !== "win" || streak.games < HOME_STREAK_MIN_GAMES) {
    return null;
  }
  return {
    line: {
      kind: "streak",
      ...who,
      at: newest.game_creation_ms,
      games: streak.games,
      atLeast: streak.games === whole.length && person.completeSinceMs !== null,
    },
    matchIds: new Set(
      whole.slice(0, streak.games).map((game) => game.match_id),
    ),
  };
}

function rankUpLines(
  person: HomePerson,
  who: Who,
  moves: readonly RankMove[],
): HomeFeedItem[] {
  return moves.flatMap((move): HomeFeedItem[] =>
    move.promotedTo !== null && person.puuids.has(move.puuid)
      ? [
          {
            kind: "rankUp",
            ...who,
            at: move.at,
            queue: move.queue,
            rank: move.promotedTo,
          },
        ]
      : [],
  );
}

function matchOf(item: HomeFeedItem): string {
  return item.kind === "game" || item.kind === "pentakill" ? item.matchId : "";
}

/**
 * What the viewer's friends did in the last seven days, newest first and at
 * most fifty lines. A win streak is one line, not one line per win. The
 * viewer's own games are not in it; they have the You
 * panel. Derived per request from the games already read for the page.
 */
export function buildHomeFeed(input: {
  people: readonly HomePerson[];
  moves: readonly RankMove[];
  nowMs: number;
}): HomeFeedItem[] {
  const sinceMs = input.nowMs - HOME_FEED_DAYS * DAY_MS;
  const viewer = input.people.find((person) => person.isYou);
  const viewerGames = new Map(
    (viewer?.games ?? []).map((game) => [game.match_id, game] as const),
  );
  const moves = input.moves.filter((move) => move.at >= sinceMs);
  return input.people
    .filter((person) => !person.isYou)
    .flatMap((person) => {
      const who = {
        playerId: person.playerId,
        alias: person.alias,
        guildIds: person.guildIds,
      };
      const streak = winStreak(person, who, sinceMs);
      return [
        ...gameLines(person, who, sinceMs, {
          viewerGames,
          folded: streak?.matchIds,
        }),
        ...(streak === null ? [] : [streak.line]),
        ...rankUpLines(person, who, moves),
      ];
    })
    .toSorted(
      (left, right) =>
        right.at - left.at ||
        KIND_ORDER[left.kind] - KIND_ORDER[right.kind] ||
        comparePersonIds(left.playerId, right.playerId) ||
        matchOf(left).localeCompare(matchOf(right)),
    )
    .slice(0, HOME_FEED_LINES);
}
