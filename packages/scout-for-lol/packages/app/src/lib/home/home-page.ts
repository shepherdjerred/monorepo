import {
  LaneSchema,
  championNameToDisplayName,
  type PersonId,
} from "@scout-for-lol/data";
import type { ScoutRank } from "@scout-for-lol/design-system/assets";
import { gameSentence } from "@scout-for-lol/design-system/domain/rows/game-sentence-row";
import { relativeWhen } from "#src/lib/format/relative-time.ts";
import {
  championName,
  elapsedLabel,
  friendsTitle,
  joinNames,
  lanePlaying,
  rankCrestTier,
  rankDivision,
  rankLabel,
  type Instant,
} from "#src/lib/live/live-game.ts";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";

export type HomeData = RouterOutputs["consumerHome"]["overview"];
export type HomeFeedItem = HomeData["feed"][number];
export type HomeYou = NonNullable<HomeData["you"]>;
export type HomeChallengeData = NonNullable<HomeData["challenge"]>;

/** Lines the feed shows before "See the whole week". */
export const FEED_PREVIEW = 5;

/** A challenge with more steps than this is not drawn as one disc per step. */
export const MAX_STEP_DISCS = 10;

export type HomeHero = {
  title: string;
  live: {
    lead: string;
    sub: string;
    /** The champion whose art fills the hero. */
    championId: number;
    to: string;
  } | null;
};

/**
 * The hero in words: a greeting and, when a friend is in a game, who and what
 * they are playing. The viewer's own game leads only when no friend is in it.
 */
export function homeHero(home: HomeData, now: Instant): HomeHero {
  const title = `Hi, ${home.viewer.name}`;
  const { live } = home;
  if (live === null) return { title, live: null };
  const others = live.friends.filter((friend) => !friend.isYou);
  const playing = others.length === 0 ? live.friends : others;
  const [lead] = playing;
  if (lead === undefined) {
    throw new Error(`Live game ${live.riotMatchId} has no one in it`);
  }
  const lane = LaneSchema.nullable().parse(lead.lane);
  const timing = elapsedLabel({
    startedAt: live.startedAt,
    detectedAt: live.detectedAt,
    now,
  });
  const sentence =
    playing.length === 1
      ? `Playing ${championName(lead.championId)}${
          lane === null ? "" : ` ${lanePlaying(lane)}`
        }`
      : `Playing ${joinNames(
          playing.map((friend) => championName(friend.championId)),
        )}`;
  return {
    title,
    live: {
      lead:
        others.length === 0
          ? "You are in a game right now."
          : `${friendsTitle(others.map((friend) => friend.alias))} ${
              others.length === 1 ? "is" : "are"
            } in a game right now.`,
      sub: `${sentence}, ${timing}.`,
      championId: lead.championId,
      to: `/live/${live.riotMatchId}`,
    },
  };
}

/** The server ids a chip can switch; every one of them starts on. */
export function allGuildIds(guilds: readonly { id: string }[]): Set<string> {
  return new Set(guilds.map((guild) => guild.id));
}

/** Turn one server on or off. The last one on stays on: a feed of nothing is no feed. */
export function toggleGuild(selected: ReadonlySet<string>, id: string) {
  if (!selected.has(id)) return new Set([...selected, id]);
  return selected.size === 1
    ? new Set(selected)
    : new Set([...selected].filter((other) => other !== id));
}

/** The lines of the servers that are on. A friend in two servers shows in either. */
export function visibleFeed(
  feed: readonly HomeFeedItem[],
  selected: ReadonlySet<string>,
): HomeFeedItem[] {
  return feed.filter((item) =>
    item.guildIds.some((guildId) => selected.has(guildId)),
  );
}

export type FeedLine = {
  key: string;
  person: string;
  /** The champion worn as a badge; none draws a spark in its place. */
  championId: number | null;
  /** The person's name, in bold. */
  lead: string;
  /** The rest of the sentence. */
  rest: string;
  /** A highlight worth a mark after the sentence. */
  highlight: string | null;
  when: string;
  to: string;
};

function matchPath(playerId: PersonId, matchId: string): string {
  return `/players/${playerId.toString()}/matches/${matchId}`;
}

function streakText(item: Extract<HomeFeedItem, { kind: "streak" }>): string {
  return item.atLeast
    ? ` is on a win streak of at least ${item.games.toString()} games`
    : ` is on a ${item.games.toString()}-game win streak`;
}

/** One line of the feed as the words, the face and where it links. */
export function feedLine(item: HomeFeedItem, nowMs: number): FeedLine {
  const common = {
    person: item.alias,
    when: relativeWhen(item.at, nowMs),
  };
  switch (item.kind) {
    case "game": {
      const { lead, rest } = gameSentence({
        result: item.win ? "win" : "loss",
        championName: championNameToDisplayName(item.championName),
        person: item.alias,
        ...(item.withYou ? { suffix: "with you" } : {}),
        kda: {
          kills: item.kills,
          deaths: item.deaths,
          assists: item.assists,
        },
      });
      return {
        ...common,
        key: `game-${item.playerId.toString()}-${item.matchId}`,
        championId: item.championId,
        lead,
        rest,
        highlight: null,
        to: matchPath(item.playerId, item.matchId),
      };
    }
    case "pentakill":
      return {
        ...common,
        key: `pentakill-${item.playerId.toString()}-${item.matchId}`,
        championId: item.championId,
        lead: item.alias,
        rest: ` got a pentakill as ${championNameToDisplayName(item.championName)}`,
        highlight: "Pentakill",
        to: matchPath(item.playerId, item.matchId),
      };
    case "streak":
      return {
        ...common,
        key: `streak-${item.playerId.toString()}-${item.at.toString()}`,
        championId: null,
        lead: item.alias,
        rest: streakText(item),
        highlight: null,
        to: `/players/${item.playerId.toString()}`,
      };
    case "rankUp":
      return {
        ...common,
        key: `rank-${item.playerId.toString()}-${item.queue}-${item.at.toString()}`,
        championId: null,
        lead: item.alias,
        rest: ` reached ${rankLabel(item.rank)}${
          item.queue === "flex" ? " in Flex" : ""
        }`,
        highlight: null,
        to: `/players/${item.playerId.toString()}`,
      };
  }
}

export type YouLines = {
  lead: string | null;
  sub: string | null;
  to: string;
  rank: {
    crest: ScoutRank;
    division: string | undefined;
    leaguePoints: number;
    secondary: string | undefined;
  } | null;
};

function formLead(form: NonNullable<HomeYou["form"]>): string {
  if (form.games === 1) {
    return form.wins === 1 ? "Won the last game" : "Lost the last game";
  }
  return `Won ${form.wins.toString()} of the last ${form.games.toString()}`;
}

function streakSub(streak: NonNullable<HomeYou["form"]>["streak"]) {
  if (streak === null || streak.games < 2) return null;
  const kind = streak.result === "win" ? "win" : "losing";
  return streak.atLeast
    ? `On a ${kind} streak of at least ${streak.games.toString()} games.`
    : `On a ${streak.games.toString()}-game ${kind} streak.`;
}

/** The quieter second line: the Flex rank beside a Solo/Duo one, or "Flex" alone. */
function otherQueue(rank: HomeYou["rank"]): string | undefined {
  if (rank.solo === null) return "Flex";
  return rank.flex === null
    ? undefined
    : `${rankLabel(rank.flex)}, ${rank.flex.lp.toString()} LP in Flex`;
}

function rankLines(rank: HomeYou["rank"]): YouLines["rank"] {
  const lead = rank.solo ?? rank.flex;
  if (lead === null) return null;
  return {
    crest: rankCrestTier(lead),
    division: rankDivision(lead),
    leaguePoints: lead.lp,
    secondary: otherQueue(rank),
  };
}

/** The You panel: how the last games went, the streak and the rank held. */
export function youLines(you: HomeYou): YouLines {
  return {
    lead: you.form === null ? null : formLead(you.form),
    sub: you.form === null ? null : streakSub(you.form.streak),
    to: `/players/${you.playerId.toString()}`,
    rank: rankLines(you.rank),
  };
}

export type ChallengeLines = {
  lead: string;
  sub: string;
  to: string;
  /** Discs to draw, or none when there are too many steps for a disc each. */
  steps: { done: number; total: number } | null;
};

export function challengeLines(challenge: HomeChallengeData): ChallengeLines {
  return {
    lead: `${challenge.done.toString()} of ${challenge.total.toString()} done`,
    sub: challenge.summary,
    to: `/challenge-runs/${challenge.runId}`,
    steps:
      challenge.total <= MAX_STEP_DISCS
        ? { done: challenge.done, total: challenge.total }
        : null,
  };
}

export type ClimberRow = {
  playerId: PersonId;
  name: string;
  you: boolean;
  points: string;
  to: string;
};

/** The week's biggest climbs: the name and the LP gained. */
export function climberRows(climbers: HomeData["climbers"]): ClimberRow[] {
  return climbers.map((climber) => ({
    playerId: climber.playerId,
    name: climber.alias,
    you: climber.isYou,
    points: `+${climber.lpDelta.toString()}`,
    to: `/players/${climber.playerId.toString()}`,
  }));
}
