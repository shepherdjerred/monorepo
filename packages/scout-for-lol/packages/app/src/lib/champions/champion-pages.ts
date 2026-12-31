import {
  LOW_SAMPLE_GAME_THRESHOLD,
  laneToString,
  type Lane,
  type DiscordGuildId,
} from "@scout-for-lol/data";
import { browserModernChampions } from "@scout-for-lol/data/browser-assets";
import type { MatchupPickerOption } from "@scout-for-lol/design-system/domain/profile/matchup-picker-model";
import { formatPercent } from "@scout-for-lol/design-system/domain/profile/win-rate-bar";
import { matchupPath } from "#src/lib/matchup/matchup-path.ts";
import type { PlayerProfileFilters } from "#src/lib/player/player-profile-filters.ts";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";

type IndexOutput = RouterOutputs["consumerChampion"]["index"];
export type IndexChampion = IndexOutput["champions"][number];
export type ComparisonRow =
  RouterOutputs["consumerChampion"]["compare"]["rows"][number];
export type MatchupEntry =
  RouterOutputs["consumerChampion"]["matchups"]["matchups"][number];
type MatchupTally = NonNullable<MatchupEntry["you"]>;

/** Rows the "Popular with your friends" list shows before a search narrows it. */
export const POPULAR_LIMIT = 10;
/** Champions "Yours" lists. */
export const YOURS_LIMIT = 5;
/** Games against a champion before a matchup counts as good or rough. */
export const MATCHUP_MIN_GAMES = 3;
/** Matchups listed under each of "does well" and "has a hard time". */
export const MATCHUP_LIMIT = 3;

/** The scope both champion pages send: the page filters and the chosen servers. */
export function championScopeInput(
  filters: PlayerProfileFilters,
  guildIds: DiscordGuildId[] | undefined,
) {
  return {
    games: filters.games,
    ...(filters.queues === undefined ? {} : { queues: filters.queues }),
    ...(guildIds === undefined ? {} : { guildIds }),
  };
}

function percent(fraction: number): string {
  return formatPercent(fraction * 100);
}

function plural(count: number, one: string, many: string): string {
  return `${count.toString()} ${count === 1 ? one : many}`;
}

/** "8 games", "1 game". */
export function gamesText(games: number): string {
  return plural(games, "game", "games");
}

export function ordinal(value: number): string {
  const lastTwo = value % 100;
  if (lastTwo >= 11 && lastTwo <= 13) return `${value.toString()}th`;
  const suffix = { 1: "st", 2: "nd", 3: "rd" }[value % 10] ?? "th";
  return `${value.toString()}${suffix}`;
}

export type PageLines = { lead: string; sub?: string };

/** The hero of the index: the champion the servers play most, and who is best on it. */
export function championsIndexLines(
  champion: IndexChampion,
  sharesServer: boolean,
): PageLines {
  const lead = sharesServer
    ? `${champion.name} is the favourite in your servers.`
    : `${champion.name} is your favourite.`;
  const best = champion.bestFriend;
  if (champion.friendCount > 0 && best?.qualified === true) {
    return {
      lead,
      sub: `${plural(champion.friendCount, "friend plays", "friends play")} ${champion.name}, and ${best.alias} is the best of them at ${percent(best.winRate)}.`,
    };
  }
  if (champion.friendCount > 0) {
    return {
      lead,
      sub: `${plural(champion.friendCount, "friend plays", "friends play")} ${champion.name}.`,
    };
  }
  if (champion.you !== null) {
    return {
      lead,
      sub: `You have won ${percent(champion.you.winRate)} of ${plural(champion.you.games, "game", "games")}.`,
    };
  }
  return { lead };
}

/** The viewer's champions, most played first. */
export function yoursChampions(
  champions: readonly IndexChampion[],
): IndexChampion[] {
  return champions
    .filter((champion) => champion.you !== null)
    .toSorted(
      (left, right) =>
        (right.you?.games ?? 0) - (left.you?.games ?? 0) ||
        left.name.localeCompare(right.name),
    )
    .slice(0, YOURS_LIMIT);
}

/**
 * What the friends play: most friends first. A search looks through every
 * champion; without one the list stops at {@link POPULAR_LIMIT}.
 */
export function popularChampions(
  champions: readonly IndexChampion[],
  query: string,
): IndexChampion[] {
  const needle = query.trim().toLocaleLowerCase();
  const played = champions.filter((champion) => champion.friendCount > 0);
  return needle.length > 0
    ? played.filter((champion) =>
        champion.name.toLocaleLowerCase().includes(needle),
      )
    : played.slice(0, POPULAR_LIMIT);
}

export function recordText(wins: number, losses: number): string {
  const won = wins === 0 ? "no wins" : plural(wins, "win", "wins");
  const lost = losses === 0 ? "no losses" : plural(losses, "loss", "losses");
  return `${won}, ${lost}`;
}

/** "Won 7 of the last 10": how the newest games on the champion went. */
export function formText(row: ComparisonRow): string {
  const won = row.last10.filter((game) => game.win).length;
  return `Won ${won.toString()} of the last ${row.last10.length.toString()}`;
}

export type ChampionHeroInput = {
  name: string;
  qualifyingGames: number;
  /** Everyone with enough games, best win rate first. */
  qualified: readonly ComparisonRow[];
  /** Everyone with fewer games. */
  small: readonly ComparisonRow[];
  /** More qualified rows exist than were read. */
  truncated: boolean;
};

function pooledWinRate(rows: readonly ComparisonRow[]): number {
  const games = rows.reduce((total, row) => total + row.games, 0);
  const wins = rows.reduce((total, row) => total + row.wins, 0);
  return wins / games;
}

function viewerLines(input: ChampionHeroInput, index: number): PageLines {
  const viewer = input.qualified[index];
  if (viewer === undefined) throw new Error("Viewer row is out of range");
  const count = input.qualified.length;
  if (viewer.guild === null) {
    return {
      lead: `You have won ${percent(viewer.winRate)} of ${gamesText(viewer.games)} on ${input.name}.`,
    };
  }
  if (count === 1) {
    return {
      lead: `You are the only one in your servers with ${input.qualifyingGames.toString()} games on ${input.name}.`,
      sub: `${percent(viewer.winRate)} from ${viewer.games.toString()} games.`,
    };
  }
  const rank = index === 0 ? "best" : `${ordinal(index + 1)} best`;
  const of = input.truncated ? "" : ` of ${count.toString()}`;
  if (input.truncated) {
    // The leaderboard is only its first page, so neither the group average
    // nor "the most games" can be said of the whole group.
    return {
      lead: `You have the ${rank} win rate${of} in your servers.`,
      sub: `${percent(viewer.winRate)} from ${viewer.games.toString()} games.`,
    };
  }
  const most = input.qualified.every((row) => row.games <= viewer.games);
  const games = most
    ? `with the most games: ${viewer.games.toString()}`
    : `from ${viewer.games.toString()} games`;
  return {
    lead: `You have the ${rank} win rate${of} in your servers.`,
    sub: `${percent(viewer.winRate)} against a group average of ${percent(pooledWinRate(input.qualified))}, ${games}.`,
  };
}

/** The words of the champion page's hero, from who has played it. */
export function championHeroLines(input: ChampionHeroInput): PageLines {
  const viewerIndex = input.qualified.findIndex((row) => row.viewerLinked);
  if (viewerIndex !== -1) return viewerLines(input, viewerIndex);
  const viewerSmall = input.small.find((row) => row.viewerLinked);
  if (viewerSmall !== undefined) {
    return {
      lead: `You have ${recordText(viewerSmall.wins, viewerSmall.losses)} on ${input.name}.`,
    };
  }
  const best = input.qualified[0];
  if (best !== undefined) {
    return {
      lead: `${best.alias} is best on ${input.name}, at ${percent(best.winRate)}.`,
    };
  }
  const players = input.small.length;
  return {
    lead: `${plural(players, "player has", "players have")} played ${input.name}.`,
  };
}

type LaneCandidate = { row: ComparisonRow; games: number; rate: number };

/**
 * Who is ahead at 15 minutes most often on the champion, and where the viewer
 * stands: "RiverQuartz is ahead at 15 minutes most often, in 62.0% of 34 games.
 * You're next, with 59.0% of 39." Only people with enough lane games to compare
 * count, and nothing is said while the lake has no lane data, with fewer than
 * two such people, or when more people exist than the page read (the leader
 * could be one of them).
 */
export function laneLeadersLine(
  rows: readonly ComparisonRow[],
  truncated: boolean,
): string | undefined {
  if (truncated) return undefined;
  const ranked = rows
    .flatMap((row): LaneCandidate[] =>
      row.ahead15 === null || row.ahead15.games < LOW_SAMPLE_GAME_THRESHOLD
        ? []
        : [
            {
              row,
              games: row.ahead15.games,
              rate: row.ahead15.ahead / row.ahead15.games,
            },
          ],
    )
    .toSorted(
      (left, right) =>
        right.rate - left.rate ||
        right.games - left.games ||
        left.row.alias.localeCompare(right.row.alias),
    );
  const [leader] = ranked;
  if (leader === undefined || ranked.length < 2) return undefined;
  const subject = leader.row.viewerLinked
    ? "You are"
    : `${leader.row.alias} is`;
  const first = `${subject} ahead at 15 minutes most often, in ${percent(leader.rate)} of ${leader.games.toString()} games.`;
  const viewerIndex = ranked.findIndex((entry) => entry.row.viewerLinked);
  const viewer = ranked[viewerIndex];
  if (viewer === undefined || viewerIndex === 0) return first;
  const place = viewerIndex === 1 ? "next" : ordinal(viewerIndex + 1);
  return `${first} You're ${place}, with ${percent(viewer.rate)} of ${viewer.games.toString()}.`;
}

function matchupWinRate(tally: MatchupTally): number {
  return tally.wins / tally.games;
}

export type MatchupGroups = {
  /** The headline: "Good against Yasuo, rough against Syndra". */
  lead: string | undefined;
  good: MatchupEntry[];
  hard: MatchupEntry[];
};

function splitCountedMatchups(
  matchups: readonly MatchupEntry[],
  options: { includeEven: boolean; limit?: number },
): { good: MatchupEntry[]; hard: MatchupEntry[] } {
  const counted = matchups.filter(
    (entry) => entry.you !== null && entry.you.games >= MATCHUP_MIN_GAMES,
  );
  const rate = (entry: MatchupEntry): number =>
    entry.you === null ? 0 : matchupWinRate(entry.you);
  const games = (entry: MatchupEntry): number => entry.you?.games ?? 0;
  const goodAll = counted
    .filter((entry) =>
      options.includeEven ? rate(entry) >= 0.5 : rate(entry) > 0.5,
    )
    .toSorted(
      (left, right) =>
        rate(right) - rate(left) ||
        games(right) - games(left) ||
        left.opponent.name.localeCompare(right.opponent.name),
    );
  const hardAll = counted
    .filter((entry) => rate(entry) < 0.5)
    .toSorted(
      (left, right) =>
        rate(left) - rate(right) ||
        games(right) - games(left) ||
        left.opponent.name.localeCompare(right.opponent.name),
    );
  return {
    good:
      options.limit === undefined ? goodAll : goodAll.slice(0, options.limit),
    hard:
      options.limit === undefined ? hardAll : hardAll.slice(0, options.limit),
  };
}

/** The viewer's matchups split into those they win and those they lose. */
export function matchupGroups(
  matchups: readonly MatchupEntry[],
): MatchupGroups {
  const { good, hard } = splitCountedMatchups(matchups, {
    includeEven: false,
    limit: MATCHUP_LIMIT,
  });
  const best = good[0];
  const worst = hard[0];
  let lead: string | undefined;
  if (best !== undefined && worst !== undefined) {
    lead = `Good against ${best.opponent.name}, rough against ${worst.opponent.name}`;
  } else if (best !== undefined) {
    lead = `Good against ${best.opponent.name}`;
  } else if (worst !== undefined) {
    lead = `Rough against ${worst.opponent.name}`;
  }
  return { lead, good, hard };
}

/** Every counted viewer matchup split across both sides (including exact 50% on good). */
export function allMatchupGroups(matchups: readonly MatchupEntry[]): {
  good: MatchupEntry[];
  hard: MatchupEntry[];
} {
  return splitCountedMatchups(matchups, { includeEven: true });
}

/**
 * Opponent options for the app's hero matchup picker: played opponents first
 * (most games first, with your record or server games as context), followed by
 * the rest of the champion roster so any matchup can be opened directly.
 */
export function appMatchupPickerOptions(input: {
  championId: number;
  lane: Lane;
  matchups: readonly MatchupEntry[];
}): { options: MatchupPickerOption[]; quickPickCount: number } {
  const played = [...input.matchups]
    .filter((entry) => entry.opponent.championId !== input.championId)
    .toSorted(
      (left, right) =>
        right.games - left.games ||
        left.opponent.name.localeCompare(right.opponent.name),
    );
  const playedIds = new Set(played.map((entry) => entry.opponent.championId));
  const playedOptions: MatchupPickerOption[] = played.map((entry) => ({
    id: entry.opponent.championId,
    name: entry.opponent.name,
    href: matchupPath(input.championId, entry.opponent.championId, input.lane),
    detail:
      entry.you === null
        ? gamesText(entry.games)
        : `Won ${entry.you.wins.toString()} of ${gamesText(entry.you.games)}`,
  }));
  const remainingOptions: MatchupPickerOption[] = browserModernChampions
    .filter(
      (champion) =>
        champion.id !== input.championId && !playedIds.has(champion.id),
    )
    .map((champion) => ({
      id: champion.id,
      name: champion.name,
      href: matchupPath(input.championId, champion.id, input.lane),
    }));
  return {
    options: [...playedOptions, ...remainingOptions],
    quickPickCount: Math.min(4, playedOptions.length),
  };
}

/** Both lines under a matchup: the result, then the lane at 15 minutes. */
export function matchupLines(tally: MatchupTally): {
  result: string;
  lane: string | undefined;
} {
  const lane =
    tally.ahead15.games === 0
      ? undefined
      : `Ahead at 15 minutes in ${tally.ahead15.ahead.toString()} of ${plural(tally.ahead15.games, "lane game", "lane games")}`;
  return {
    result: `Won ${tally.wins.toString()} of ${plural(tally.games, "game", "games")}`,
    lane,
  };
}

/** The lane a champion's matchups open on: the chosen one, else the most played. */
export function activeLane(
  lanes: readonly { lane: Lane }[],
  chosen: Lane | undefined,
): Lane | undefined {
  const names = lanes.map((entry) => entry.lane);
  return chosen !== undefined && names.includes(chosen) ? chosen : names[0];
}

export function laneLabel(lane: Lane): string {
  return laneToString(lane);
}

export function compactPoints(points: number): string {
  return new Intl.NumberFormat("en-US", {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(points);
}
