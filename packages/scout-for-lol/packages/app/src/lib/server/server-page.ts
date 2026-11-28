import {
  rankToLeaguePoints,
  tierToOrdinal,
  type Rank,
} from "@scout-for-lol/data";
import type { FriendRowRank } from "@scout-for-lol/design-system/domain/rows/friend-row";
import {
  rankCrestTier,
  rankDivision,
  rankLabel,
} from "#src/lib/live/live-game.ts";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";

export type ServerPageData = RouterOutputs["consumerGuild"]["server"];
export type ServerRung = ServerPageData["ladder"][number];
export type ServerDuo = ServerPageData["duos"][number];
export type ServerAwards = ServerPageData["awards"];

/** The ladder opens on this many rungs; "See all" opens the rest. */
export const LADDER_PREVIEW = 8;
/** The hero names this many people; the ladder has the rest. */
export const CROWD_LIMIT = 15;
/** A duo's tally never draws more dots than this. */
export const TALLY_DOTS = 12;

const DIVISIONS_PER_TIER = 4;
const APEX_TIERS: ReadonlySet<Rank["tier"]> = new Set([
  "master",
  "grandmaster",
  "challenger",
]);

export function personPath(playerId: number): string {
  return `/players/${playerId.toString()}`;
}

export function championPath(championId: number): string {
  return `/champions/${championId.toString()}`;
}

export function matchPath(playerId: number, matchId: string): string {
  return `${personPath(playerId)}/matches/${matchId}`;
}

const ORDINAL_SUFFIX = new Map([
  [1, "st"],
  [2, "nd"],
  [3, "rd"],
]);

/** 1st, 2nd, 3rd, 4th, 11th, 21st. */
export function ordinal(place: number): string {
  const lastTwo = place % 100;
  const suffix =
    lastTwo >= 11 && lastTwo <= 13
      ? "th"
      : (ORDINAL_SUFFIX.get(place % 10) ?? "th");
  return `${place.toString()}${suffix}`;
}

function divisionSlot(rank: Rank): number {
  return (
    tierToOrdinal(rank.tier) * DIVISIONS_PER_TIER +
    (DIVISIONS_PER_TIER - rank.division)
  );
}

const NUMBER_WORDS = ["no", "one", "two", "three", "four", "five", "six"];

function countWord(count: number): string {
  return NUMBER_WORDS[count] ?? count.toString();
}

/**
 * How far the viewer trails the leader: whole divisions when both hold a
 * divided rank and are in different ones, LP otherwise.
 */
export function gapBehind(leader: Rank, viewer: Rank): string {
  if (!APEX_TIERS.has(leader.tier) && !APEX_TIERS.has(viewer.tier)) {
    const divisions = divisionSlot(leader) - divisionSlot(viewer);
    if (divisions > 0) {
      return `${countWord(divisions)} ${divisions === 1 ? "division" : "divisions"} behind`;
    }
  }
  const points = Math.max(
    0,
    rankToLeaguePoints(leader) - rankToLeaguePoints(viewer),
  );
  return `${points.toString()} LP behind`;
}

export type ServerHeroLines = {
  /** The leader and their rank; absent while nobody on the ladder is ranked. */
  lead: string | undefined;
  /** The head count and where the viewer stands. */
  sub: string;
};

/** The hero's two lines, from the ladder alone. */
export function heroLines(ladder: readonly ServerRung[]): ServerHeroLines {
  const [first] = ladder;
  if (first === undefined) return { lead: undefined, sub: "No players yet." };
  const lead =
    first.rank === null
      ? undefined
      : `${first.isYou ? "You lead" : `${first.alias} leads`} the server at ${rankLabel(first.rank)}.`;
  const count = `${ladder.length.toString()} ${ladder.length === 1 ? "player" : "players"}.`;
  const viewer = ladder.find((rung) => rung.isYou);
  if (viewer === undefined || viewer.rank === null) {
    return { lead, sub: count };
  }
  if (viewer.place === 1) return { lead, sub: `${count} You're 1st.` };
  const place = ordinal(viewer.place);
  const gap =
    first.rank === null ? undefined : gapBehind(first.rank, viewer.rank);
  return {
    lead,
    sub: `${count} You're ${place}${gap === undefined ? "" : `, ${gap}`}.`,
  };
}

/** The hero's people: the top of the ladder, in ladder order. */
export function crowdOf(ladder: readonly ServerRung[]): ServerRung[] {
  return ladder.slice(0, CROWD_LIMIT);
}

/** "Emerald II" for a ranked player and "Unranked" for the rest. */
export function rungRankName(rung: ServerRung): string {
  return rung.rank === null ? "Unranked" : rankLabel(rung.rank);
}

/** A rung's rank as the ladder row draws it; none for an unranked player. */
export function rungRank(rung: ServerRung): FriendRowRank | undefined {
  if (rung.rank === null) return undefined;
  const division = rankDivision(rung.rank);
  return {
    rank: rankCrestTier(rung.rank),
    ...(division === undefined ? {} : { division }),
    leaguePoints: rung.rank.lp,
  };
}

export type AwardWho = { person: string; you: boolean } | { champion: number };

export type AwardLine = {
  key: string;
  title: string;
  detail: string;
  who: AwardWho;
  /** An app path. */
  to: string;
};

const MULTI_KILL_NAMES: Record<number, string> = {
  4: "quadrakill",
  5: "pentakill",
};

function multiKillName(count: number): string {
  const name = MULTI_KILL_NAMES[count];
  if (name === undefined) {
    throw new Error(`No name for a ${count.toString()}-kill streak`);
  }
  return name;
}

/** The week's awards that were earned, in the order the page shows them. */
export function awardLines(awards: ServerAwards): AwardLine[] {
  const lines: AwardLine[] = [];
  const { biggestClimb, mostGames, longestStreak, playOfTheWeek } = awards;
  if (biggestClimb !== null) {
    lines.push({
      key: "climb",
      title: "Biggest climb",
      detail: `${biggestClimb.player.alias}, +${biggestClimb.lp.toString()} LP`,
      who: {
        person: biggestClimb.player.alias,
        you: biggestClimb.player.isYou,
      },
      to: personPath(biggestClimb.player.playerId),
    });
  }
  if (mostGames !== null) {
    lines.push({
      key: "games",
      title: "Most games",
      detail: `${mostGames.player.alias}, ${mostGames.games.toString()} games`,
      who: { person: mostGames.player.alias, you: mostGames.player.isYou },
      to: personPath(mostGames.player.playerId),
    });
  }
  if (longestStreak !== null) {
    lines.push({
      key: "streak",
      title: "Longest streak",
      detail: `${longestStreak.player.alias}, ${longestStreak.wins.toString()} wins in a row`,
      who: {
        person: longestStreak.player.alias,
        you: longestStreak.player.isYou,
      },
      to: personPath(longestStreak.player.playerId),
    });
  }
  if (playOfTheWeek !== null) {
    lines.push({
      key: "play",
      title: "Play of the week",
      detail: `${playOfTheWeek.player.alias}'s ${multiKillName(playOfTheWeek.multiKill)} as ${playOfTheWeek.championName}`,
      who: { champion: playOfTheWeek.championId },
      to: matchPath(playOfTheWeek.player.playerId, playOfTheWeek.matchId),
    });
  }
  return lines;
}

/** "You and RiverQuartz": the viewer, when in the pair, is named first. */
export function duoName(duo: ServerDuo): string {
  return duo.players
    .map((player) => (player.isYou ? "You" : player.alias))
    .join(" and ");
}

export function duoLine(duo: ServerDuo): string {
  return `${duo.games.toString()} games together, won ${duo.wins.toString()}`;
}

/** The player a duo's card opens: the viewer's partner, else the first named. */
export function duoLinkTarget(duo: ServerDuo): number {
  const target = duo.players.find((player) => !player.isYou) ?? duo.players[0];
  if (target === undefined) throw new Error("A duo with no players");
  return target.playerId;
}

/**
 * The dots under a duo: wins first, then losses. Past `TALLY_DOTS` games the
 * dots keep the win share, since the line beside them has the counts.
 */
export function tallyDots(duo: ServerDuo): { wins: number; losses: number } {
  if (duo.games <= TALLY_DOTS) {
    return { wins: duo.wins, losses: duo.games - duo.wins };
  }
  const wins = Math.round((duo.wins / duo.games) * TALLY_DOTS);
  return { wins, losses: TALLY_DOTS - wins };
}
