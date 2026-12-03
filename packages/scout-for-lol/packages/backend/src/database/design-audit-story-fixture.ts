import { RiotMatchIdSchema } from "@scout-for-lol/domain/identity/brands.ts";
import {
  LeaguePuuidSchema,
  type DiscordAccountId,
  type LeaguePuuid,
} from "@scout-for-lol/data";
import type { PrismaClient } from "#generated/prisma/client/index.js";
import { designAuditArenaGame } from "#src/database/design-audit-arena-fixture.ts";
import type { TestLakeMatchFact } from "#src/testing/report-lake/rows.ts";
import { storyMatchFixture } from "#src/testing/report-lake/story-match-fixture.ts";
import { STORY_SEATS } from "#src/testing/report-lake/story-match-seats.ts";

/**
 * The Match page's audit game: a ranked Summoner's Rift win with a 28-minute
 * timeline, played by the audit player with two tracked friends on the team.
 */
export const DESIGN_AUDIT_STORY_MATCH_ID =
  RiotMatchIdSchema.parse("NA1_9500000001");

const CREATED_AT = new Date("2026-01-01T09:00:00.000Z");
/** The story's blue bot and support seats are tracked friends. */
const FRIEND_SEATS = new Map([
  [4, "r"],
  [5, "s"],
]);

/**
 * What the audit player holds at the end of the story game, from the purchases
 * on its timeline: the boots were upgraded to Sorcerer's Shoes, so the Boots
 * bought first are gone, and the build is Malignance, Sorcerer's Shoes,
 * Shadowflame, Rabadon's and Zhonya's, then the trinket.
 */
const VIEWER_FINAL_ITEMS = [3118, 3020, 4645, 3089, 3157, 0, 3340];

/** Everyone else ends with the boots they bought and their three core items. */
function finalItems(fact: TestLakeMatchFact): number[] {
  const seat = STORY_SEATS.find(
    (candidate) => candidate.participantId === fact.participantId,
  );
  if (seat === undefined) throw new Error("Story fact names no seat");
  return [1001, ...seat.core, 0, 0, 3340];
}

function puuidFor(participantId: number): LeaguePuuid {
  const friend = FRIEND_SEATS.get(participantId);
  return LeaguePuuidSchema.parse(
    (friend === undefined
      ? `story-${participantId.toString()}`
      : `friend-${friend}`
    ).padEnd(78, "x"),
  );
}

/**
 * The lake rows for the story game, with the viewer as the audit player, and
 * the Match page's Arena game beside it.
 */
export function designAuditStoryGame(viewer: {
  playerId: number;
  alias: string;
  puuid: LeaguePuuid;
  discordId: DiscordAccountId;
}) {
  const story = storyMatchFixture({
    matchId: DESIGN_AUDIT_STORY_MATCH_ID,
    gameCreationAt: CREATED_AT,
    viewer: {
      playerId: viewer.playerId,
      playerAlias: viewer.alias,
      puuid: viewer.puuid,
    },
    puuidOf: puuidFor,
  });
  const arena = designAuditArenaGame(viewer);
  return {
    ...story,
    matchFacts: [
      ...story.matchFacts.map((fact) => ({
        ...fact,
        discordId: viewer.discordId,
        items: VIEWER_FINAL_ITEMS,
      })),
      ...arena.matchFacts,
    ],
    untrackedMatchFacts: [
      ...story.untrackedMatchFacts.map((fact) => ({
        ...fact,
        items: finalItems(fact),
      })),
      ...arena.untrackedMatchFacts,
    ],
  };
}

/** The ranked snapshots that give the story game its LP change. */
async function seedDesignAuditStoryRank(input: {
  prisma: PrismaClient;
  puuid: LeaguePuuid;
  now: Date;
}) {
  await input.prisma.matchRankHistory.create({
    data: {
      matchId: DESIGN_AUDIT_STORY_MATCH_ID,
      puuid: input.puuid,
      queueType: "solo",
      rankBefore: JSON.stringify({
        tier: "emerald",
        division: 2,
        lp: 43,
        wins: 40,
        losses: 35,
      }),
      rankAfter: JSON.stringify({
        tier: "emerald",
        division: 2,
        lp: 64,
        wins: 41,
        losses: 35,
      }),
      matchGameCreationAt: CREATED_AT,
      matchGameEndAt: new Date(CREATED_AT.getTime() + 28 * 60_000),
      capturedAt: input.now,
    },
  });
}

/** Seed the story game's rank change and return its lake rows. */
export async function seedDesignAuditStory(input: {
  prisma: PrismaClient;
  playerId: number;
  alias: string;
  puuid: LeaguePuuid;
  discordId: DiscordAccountId;
  now: Date;
}) {
  await seedDesignAuditStoryRank(input);
  return designAuditStoryGame(input);
}

type StoryTimelines = Pick<
  ReturnType<typeof designAuditStoryGame>,
  | "timelineFrames"
  | "timelineEvents"
  | "timelineCoverage"
  | "timelineEventParticipants"
>;

/** The timeline rows of several fixtures, concatenated in order. */
export function concatTimelines(
  parts: readonly Partial<StoryTimelines>[],
): StoryTimelines {
  return {
    timelineFrames: parts.flatMap((part) => part.timelineFrames ?? []),
    timelineEvents: parts.flatMap((part) => part.timelineEvents ?? []),
    timelineCoverage: parts.flatMap((part) => part.timelineCoverage ?? []),
    timelineEventParticipants: parts.flatMap(
      (part) => part.timelineEventParticipants ?? [],
    ),
  };
}
