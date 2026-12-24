import {
  Prisma,
  type PrismaClient,
  type StoryRankSnapshot as PrismaStoryRankSnapshot,
} from "#generated/prisma/client.ts";
import type { ChronoFilter } from "@shepherdjerred/orange/shared/types.ts";
import type { StoryRankRecord, UpsertStoryRankInput } from "./store-types.ts";

const PRISMA_CHRONO_MAX_RANK: Readonly<Record<ChronoFilter, number | null>> = {
  top10: 10,
  top20: 20,
  top50pct: 15,
  homepage: 30,
  all: null,
};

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
            ${item.score}, ${item.descendants}, NOW(), NOW()
          )`,
      );
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "hn_story_rank_snapshots" (
          "item_id", "title", "url", "domain", "by", "story_time",
          "best_rank", "current_rank", "score", "descendants",
          "first_seen_at", "last_seen_at"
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
          "last_seen_at" = NOW()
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

export async function listPrismaChronoStories(
  prisma: PrismaClient,
  input: {
    readonly filter: ChronoFilter;
    readonly beforeTime?: Date | undefined;
    readonly limit: number;
  },
): Promise<readonly StoryRankRecord[]> {
  const maxRank = PRISMA_CHRONO_MAX_RANK[input.filter];
  const rows = await prisma.storyRankSnapshot.findMany({
    where: {
      ...(maxRank === null ? {} : { bestRank: { lte: maxRank } }),
      ...(input.beforeTime === undefined
        ? {}
        : { storyTime: { lt: input.beforeTime } }),
    },
    orderBy: [{ storyTime: "desc" }, { itemId: "desc" }],
    take: input.limit,
  });
  return rows.map((row) => toPrismaRankRecord(row));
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
