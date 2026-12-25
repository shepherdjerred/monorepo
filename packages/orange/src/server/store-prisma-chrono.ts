import {
  Prisma,
  type PrismaClient,
  type StoryRankSnapshot as PrismaStoryRankSnapshot,
} from "#generated/prisma/client.ts";
import type { StoryRankRecord, UpsertStoryRankInput } from "./store-types.ts";

function toPrismaRankRecord(row: PrismaStoryRankSnapshot): StoryRankRecord {
  return {
    itemId: row.itemId,
    title: row.title,
    url: row.url,
    domain: row.domain,
    by: row.by,
    storyTime: row.storyTime,
    bestRank: row.bestRank,
    currentRank: row.currentRank,
    score: row.score,
    descendants: row.descendants,
    firstSeenAt: row.firstSeenAt,
    lastSeenAt: row.lastSeenAt,
    frontPageAt: row.frontPageAt,
  };
}

function deduplicateRankInputs(
  items: readonly UpsertStoryRankInput[],
): UpsertStoryRankInput[] {
  const byId = new Map<number, UpsertStoryRankInput>();
  for (const item of items) {
    const existing = byId.get(item.itemId);
    if (existing === undefined) {
      byId.set(item.itemId, item);
    } else {
      byId.set(item.itemId, {
        ...item,
        rank: Math.min(existing.rank, item.rank),
        currentRank: item.currentRank ?? existing.currentRank,
        frontPageAt: existing.frontPageAt ?? item.frontPageAt,
      });
    }
  }
  return [...byId.values()];
}

export async function upsertPrismaRankSnapshots(
  prisma: PrismaClient,
  items: readonly UpsertStoryRankInput[],
  clearOtherCurrentRanks: boolean,
): Promise<number> {
  const deduped = deduplicateRankInputs(items);
  await prisma.$transaction(async (tx) => {
    if (deduped.length > 0) {
      const valueTuples = deduped.map(
        (item) =>
          Prisma.sql`(
            ${item.itemId}, ${item.title}, ${item.url}, ${item.domain},
            ${item.by}, ${item.storyTime}, ${item.rank}, ${item.currentRank},
            ${item.score}, ${item.descendants}, NOW(), NOW(),
            ${item.frontPageAt}::timestamptz
          )`,
      );
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "hn_story_rank_snapshots" (
          "item_id", "title", "url", "domain", "by", "story_time",
          "best_rank", "current_rank", "score", "descendants",
          "first_seen_at", "last_seen_at", "front_page_at"
        ) VALUES ${Prisma.join(valueTuples)}
        ON CONFLICT ("item_id") DO UPDATE SET
          "title" = EXCLUDED."title",
          "url" = EXCLUDED."url",
          "domain" = EXCLUDED."domain",
          "by" = EXCLUDED."by",
          "story_time" = EXCLUDED."story_time",
          "best_rank" = LEAST(
            "hn_story_rank_snapshots"."best_rank",
            EXCLUDED."best_rank"
          ),
          "current_rank" = EXCLUDED."current_rank",
          "score" = EXCLUDED."score",
          "descendants" = EXCLUDED."descendants",
          "last_seen_at" = NOW(),
          "front_page_at" = COALESCE(
            "hn_story_rank_snapshots"."front_page_at",
            EXCLUDED."front_page_at"
          )
      `);
    }

    if (clearOtherCurrentRanks) {
      const keepIds = deduped.map((item) => item.itemId);
      await tx.storyRankSnapshot.updateMany({
        where: {
          currentRank: { not: null },
          ...(keepIds.length > 0 ? { itemId: { notIn: keepIds } } : {}),
        },
        data: { currentRank: null },
      });
    }
  });
  return deduped.length;
}

export async function listPrismaTrackedStories(
  prisma: PrismaClient,
  limit: number,
): Promise<readonly StoryRankRecord[]> {
  const rows = await prisma.storyRankSnapshot.findMany({
    orderBy: [{ storyTime: "desc" }, { itemId: "desc" }],
    take: limit,
  });
  return rows.map((row) => toPrismaRankRecord(row));
}

export async function listPrismaFrontPageStories(
  prisma: PrismaClient,
  from: Date,
  to: Date,
): Promise<readonly StoryRankRecord[]> {
  const rows = await prisma.storyRankSnapshot.findMany({
    where: { frontPageAt: { gte: from, lt: to } },
  });
  return rows.map((row) => toPrismaRankRecord(row));
}

export async function listPrismaCurrentFrontPage(
  prisma: PrismaClient,
  maxRank: number,
): Promise<readonly StoryRankRecord[]> {
  const rows = await prisma.storyRankSnapshot.findMany({
    where: { currentRank: { lte: maxRank } },
  });
  return rows.map((row) => toPrismaRankRecord(row));
}

export async function latestPrismaFrontPageAt(
  prisma: PrismaClient,
  before: Date | null,
): Promise<Date | null> {
  const row = await prisma.storyRankSnapshot.findFirst({
    where: {
      frontPageAt: before === null ? { not: null } : { lt: before },
    },
    orderBy: { frontPageAt: "desc" },
    select: { frontPageAt: true },
  });
  return row?.frontPageAt ?? null;
}

export async function getPrismaBestRanksByIds(
  prisma: PrismaClient,
  itemIds: readonly number[],
): Promise<ReadonlyMap<number, number>> {
  const unique = [...new Set(itemIds)];
  if (unique.length === 0) return new Map<number, number>();
  const rows = await prisma.storyRankSnapshot.findMany({
    where: { itemId: { in: unique } },
    select: { itemId: true, bestRank: true },
  });
  return new Map(rows.map((row) => [row.itemId, row.bestRank]));
}
