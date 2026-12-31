import {
  championNameToDisplayName,
  ladderPoints,
  rankToLeaguePoints,
  tierToOrdinal,
  type PersonId,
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
/** The hero draws this many people; the ladder has the rest. */
export const RING_LIMIT = 8;

const DIVISIONS_PER_TIER = 4;
const APEX_TIERS: ReadonlySet<Rank["tier"]> = new Set([
  "master",
  "grandmaster",
  "challenger",
]);

export function personPath(playerId: PersonId): string {
  return `/players/${playerId.toString()}`;
}

export function championPath(championId: number): string {
  return `/champions/${championId.toString()}`;
}

export function matchPath(playerId: PersonId, matchId: string): string {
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
  // Grandmaster and Challenger cutoffs move once a day, so a leader can hold a
  // higher tier on less LP; that is not a negative gap.
  const points = Math.max(0, ladderPoints(leader) - ladderPoints(viewer));
  return `${points.toString()} LP behind`;
}

export type ServerHeroLines = {
  /** Who played most this week, else the leader; absent with nothing to say. */
  lead: string | undefined;
  /** The head count and standing, when nobody played this week. */
  sub: string | undefined;
};

function standing(ladder: readonly ServerRung[]): string {
  const [first] = ladder;
  if (first === undefined) return "No players yet.";
  const count = `${ladder.length.toString()} ${ladder.length === 1 ? "player" : "players"}.`;
  const viewer = ladder.find((rung) => rung.isYou);
  if (viewer?.rank == null) return count;
  if (viewer.place === 1) return `${count} You're 1st.`;
  const gap =
    first.rank === null ? undefined : gapBehind(first.rank, viewer.rank);
  return `${count} You're ${ordinal(viewer.place)}${gap === undefined ? "" : `, ${gap}`}.`;
}

/** The hero's words: the week's most games, else the ladder. */
export function heroLines(
  ladder: readonly ServerRung[],
  mostGames: ServerAwards["mostGames"],
): ServerHeroLines {
  if (mostGames !== null) {
    const { player, games } = mostGames;
    const who = player.isYou ? "You" : player.alias;
    return {
      lead: `${who} played the most this week, ${games.toString()} ${games === 1 ? "game" : "games"}.`,
      sub: undefined,
    };
  }
  const [first] = ladder;
  const lead =
    first?.rank == null
      ? undefined
      : `${first.isYou ? "You lead" : `${first.alias} leads`} the server at ${rankLabel(first.rank)}.`;
  return { lead, sub: standing(ladder) };
}

/** The top of the ladder, always with the viewer. */
export function ringRungs(ladder: readonly ServerRung[]): ServerRung[] {
  const top = ladder.slice(0, RING_LIMIT);
  const you = ladder.find((rung) => rung.isYou);
  return you === undefined || top.includes(you)
    ? top
    : [...top.slice(0, RING_LIMIT - 1), you];
}

/** How long each ring is: longer for a higher rank, shortest unranked. */
export function rankRings(rungs: readonly ServerRung[]) {
  const points = rungs.map((rung) =>
    rung.rank === null ? undefined : rankToLeaguePoints(rung.rank),
  );
  const highest = Math.max(1, ...points.map((value) => value ?? 0));
  // Even the lowest rank stays longer than no rank.
  const floor = highest * 0.1;
  return rungs.map((rung, index) => {
    const value = points[index];
    return {
      id: rung.playerId.toString(),
      value: value === undefined ? floor / 2 : floor + value,
      you: rung.isYou,
    };
  });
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
      detail: `${playOfTheWeek.player.alias}'s ${multiKillName(playOfTheWeek.multiKill)} as ${championNameToDisplayName(playOfTheWeek.championName)}`,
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
