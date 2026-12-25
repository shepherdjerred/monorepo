import {
  Prisma,
  type PrismaClient,
  type StoryCategoryScore as PrismaStoryCategoryScore,
  type StoryEnrichment as PrismaStoryEnrichment,
} from "#generated/prisma/client.ts";
import { z } from "zod";
import {
  StoryMirrorLinkSchema,
  TweetPreviewSchema,
} from "@shepherdjerred/orange/shared/categories.ts";
import { THRESHOLD_MIN_PROBABILITY } from "@shepherdjerred/orange/shared/preset-categories.ts";
import {
  ContentResolutionSourceSchema,
  dedupeOrderedStrings,
  dedupeScoreInputs,
  type LlmSpendLedgerInput,
  type StoryCategoryScoreRecord,
  type StoryEnrichmentRecord,
  type UpsertStoryCategoryScoreInput,
  type UpsertStoryEnrichmentInput,
} from "./store-category-types.ts";

const MirrorsJsonSchema = z.array(StoryMirrorLinkSchema);

function toEnrichmentRecord(row: PrismaStoryEnrichment): StoryEnrichmentRecord {
  return {
    hnItemId: row.hnItemId,
    url: row.url,
    canonicalUrl: row.canonicalUrl,
    domain: row.domain,
    contentSource: ContentResolutionSourceSchema.parse(row.contentSource),
    extractedTitle: row.extractedTitle,
    excerpt: row.excerpt,
    contentHash: row.contentHash,
    mirrors: MirrorsJsonSchema.parse(row.mirrorsJson),
    tweetPreview:
      row.tweetPreviewJson === null
        ? null
        : TweetPreviewSchema.parse(row.tweetPreviewJson),
    enrichedAt: row.enrichedAt,
    categorizedAt: row.categorizedAt,
    commentScanCount: row.commentScanCount,
  };
}

function toScoreRecord(
  row: PrismaStoryCategoryScore,
): StoryCategoryScoreRecord {
  return {
    hnItemId: row.hnItemId,
    predicateHash: row.predicateHash,
    probability: row.probability,
    model: row.model,
    evaluatedAt: row.evaluatedAt,
  };
}

export async function getPrismaStoryEnrichmentsByIds(
  prisma: PrismaClient,
  itemIds: readonly number[],
): Promise<ReadonlyMap<number, StoryEnrichmentRecord>> {
  const unique = [...new Set(itemIds)];
  if (unique.length === 0) return new Map();
  const rows = await prisma.storyEnrichment.findMany({
    where: { hnItemId: { in: unique } },
  });
  return new Map(rows.map((row) => [row.hnItemId, toEnrichmentRecord(row)]));
}

export async function upsertPrismaStoryEnrichment(
  prisma: PrismaClient,
  input: UpsertStoryEnrichmentInput,
): Promise<StoryEnrichmentRecord> {
  const mirrorsJson = input.mirrors.map((mirror) => ({
    kind: mirror.kind,
    label: mirror.label,
    url: mirror.url,
    sourceCommentId: mirror.sourceCommentId,
  }));
  const tweetPreviewJson =
    input.tweetPreview === null ? Prisma.DbNull : { ...input.tweetPreview };
  const now = new Date();
  const row = await prisma.storyEnrichment.upsert({
    where: { hnItemId: input.hnItemId },
    create: {
      hnItemId: input.hnItemId,
      url: input.url,
      canonicalUrl: input.canonicalUrl,
      domain: input.domain,
      contentSource: input.contentSource,
      extractedTitle: input.extractedTitle,
      excerpt: input.excerpt,
      contentHash: input.contentHash,
      mirrorsJson,
      tweetPreviewJson,
      enrichedAt: now,
      categorizedAt: null,
      commentScanCount: input.commentScanCount,
    },
    update: {
      url: input.url,
      canonicalUrl: input.canonicalUrl,
      domain: input.domain,
      contentSource: input.contentSource,
      extractedTitle: input.extractedTitle,
      excerpt: input.excerpt,
      contentHash: input.contentHash,
      mirrorsJson,
      tweetPreviewJson,
      enrichedAt: now,
      commentScanCount: input.commentScanCount,
    },
  });
  return toEnrichmentRecord(row);
}

export async function markPrismaStoryCategorized(
  prisma: PrismaClient,
  hnItemId: number,
  at: Date,
): Promise<void> {
  await prisma.storyEnrichment.updateMany({
    where: { hnItemId },
    data: { categorizedAt: at },
  });
}

export async function getPrismaStoryCategoryScoresByIds(
  prisma: PrismaClient,
  itemIds: readonly number[],
  predicateHashes?: readonly string[],
): Promise<ReadonlyMap<number, readonly StoryCategoryScoreRecord[]>> {
  const uniqueIds = [...new Set(itemIds)];
  if (uniqueIds.length === 0) return new Map();
  const uniqueHashes =
    predicateHashes === undefined
      ? undefined
      : dedupeOrderedStrings(predicateHashes);
  if (uniqueHashes?.length === 0) {
    return new Map();
  }
  const rows = await prisma.storyCategoryScore.findMany({
    where: {
      hnItemId: { in: uniqueIds },
      ...(uniqueHashes === undefined
        ? {}
        : { predicateHash: { in: [...uniqueHashes] } }),
    },
    orderBy: [{ probability: "desc" }, { predicateHash: "asc" }],
  });
  const grouped = new Map<number, StoryCategoryScoreRecord[]>();
  for (const row of rows) {
    const record = toScoreRecord(row);
    const bucket = grouped.get(row.hnItemId);
    if (bucket === undefined) grouped.set(row.hnItemId, [record]);
    else bucket.push(record);
  }
  return grouped;
}

export async function upsertPrismaStoryCategoryScores(
  prisma: PrismaClient,
  scores: readonly UpsertStoryCategoryScoreInput[],
): Promise<number> {
  const deduped = dedupeScoreInputs(scores, new Date());
  if (deduped.length === 0) return 0;
  const tuples = deduped.map(
    (score) =>
      Prisma.sql`(
        ${score.hnItemId}, ${score.predicateHash}, ${score.probability},
        ${score.model}, ${score.evaluatedAt}
      )`,
  );
  await prisma.$executeRaw(Prisma.sql`
    INSERT INTO "orange_story_category_scores" (
      "hn_item_id", "predicate_hash", "probability", "model", "evaluated_at"
    ) VALUES ${Prisma.join(tuples)}
    ON CONFLICT ("hn_item_id", "predicate_hash") DO UPDATE SET
      "probability" = EXCLUDED."probability",
      "model" = EXCLUDED."model",
      "evaluated_at" = EXCLUDED."evaluated_at"
  `);
  return deduped.length;
}

export async function countPrismaRecentScoreMatchesByHash(
  prisma: PrismaClient,
  predicateHashes: readonly string[],
  since: Date,
  minProbability = THRESHOLD_MIN_PROBABILITY.BALANCED,
): Promise<ReadonlyMap<string, number>> {
  const unique = dedupeOrderedStrings(predicateHashes);
  const counts = new Map<string, number>();
  for (const hash of unique) counts.set(hash, 0);
  if (unique.length === 0) return counts;
  const rows = await prisma.storyCategoryScore.groupBy({
    by: ["predicateHash"],
    where: {
      predicateHash: { in: [...unique] },
      evaluatedAt: { gte: since },
      probability: { gte: minProbability },
    },
    _count: { _all: true },
  });
  for (const row of rows) {
    counts.set(row.predicateHash, row._count._all);
  }
  return counts;
}

export async function getPrismaRecentEnrichedItemIds(
  prisma: PrismaClient,
  since: Date,
  limit: number,
): Promise<readonly number[]> {
  if (limit <= 0) return [];
  const rows = await prisma.storyEnrichment.findMany({
    where: { enrichedAt: { gte: since } },
    orderBy: [{ enrichedAt: "desc" }, { hnItemId: "desc" }],
    take: limit,
    select: { hnItemId: true },
  });
  return rows.map((row) => row.hnItemId);
}

export async function recordPrismaLlmSpend(
  prisma: PrismaClient,
  input: LlmSpendLedgerInput,
): Promise<void> {
  await prisma.llmSpendLedger.create({
    data: {
      monthKey: input.monthKey,
      workload: input.workload,
      storyCount: input.storyCount,
      predicateCount: input.predicateCount,
      inputTokens: input.inputTokens,
      cachedInputTokens: input.cachedInputTokens,
      cacheWriteTokens: input.cacheWriteTokens,
      estimatedUsd: input.estimatedUsd,
    },
  });
}

export async function getPrismaMonthlyLlmSpendUsd(
  prisma: PrismaClient,
  monthKey: string,
): Promise<number> {
  const agg = await prisma.llmSpendLedger.aggregate({
    where: { monthKey },
    _sum: { estimatedUsd: true },
  });
  return agg._sum.estimatedUsd ?? 0;
}
