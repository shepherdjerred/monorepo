import type { S3Client } from "@aws-sdk/client-s3";
import type { UnscopedPrismaClient } from "#src/database/tenancy/unscoped.ts";
import { createLogger } from "#src/logger.ts";
import {
  rollUpOrKeepMeta,
  type MetaRollupSummary,
} from "#src/meta/meta-rollup.ts";
import { publishCrawlDayMetrics } from "#src/report-lake/compaction-publish.ts";
import type { ReportLakeProgress } from "#src/report-lake/compaction-types.ts";
import {
  crawlDayBudget,
  maintainCrawlTables,
} from "#src/report-lake/crawl/crawl-day-passes.ts";
import {
  REBUILD_RAW_ERASURE_SEGMENT_BUDGET,
  runCrawlErasureStep,
} from "#src/report-lake/crawl/crawl-erasure-step.ts";
import { foldCrawlInbox } from "#src/report-lake/crawl/crawl-fold.ts";
import { removeCrawlInboxSegments } from "#src/report-lake/crawl/crawl-inbox.ts";
import {
  sumCrawlRowCounts,
  type CrawlRowCounts,
} from "#src/report-lake/crawl/crawl-parquet-writer.ts";
import { createS3RawErasureObjects } from "#src/report-lake/crawl/crawl-raw-erasure-store.ts";
import {
  crawlErasedSince,
  createCrawlSegmentSource,
  loadErasedPuuidHashes,
} from "#src/report-lake/crawl/crawl-sources.ts";

const logger = createLogger("report-lake-rebuild-crawl");

function describeMetaRollup(rollup: MetaRollupSummary | undefined): string {
  if (rollup === undefined) {
    return "Meta roll-up waits for the missing crawl days; kept the published files, which cover more days";
  }
  return rollup.written
    ? `Meta roll-up wrote ${rollup.slices.toString()} slices for ${rollup.champions.toString()} champions from ${rollup.days.toString()} days`
    : "Meta roll-up found no partials";
}

/**
 * Everything a full rebuild does for the participant crawl inside its build:
 * carry and re-derive days, fold the inbox, apply erasures, and roll the
 * champion meta up. `markPublished` runs once the build is `CURRENT`.
 */
export async function rebuildCrawl(input: {
  prisma: UnscopedPrismaClient;
  client: S3Client;
  bucket: string;
  lakeDir: string;
  previousDir: string | undefined;
  buildDir: string;
  buildId: string;
  /** How long to keep starting days that must be read again. */
  budgetMs: number;
  onProgress: (progress: ReportLakeProgress) => void;
  abortSignal: AbortSignal;
}): Promise<{
  segments: number;
  rows: CrawlRowCounts;
  pendingDays: string[];
  markPublished: () => Promise<void>;
}> {
  const { prisma, client, bucket, buildDir, buildId, abortSignal } = input;
  input.onProgress({ phase: "maintaining-crawl" });
  const erased = await loadErasedPuuidHashes(prisma);
  const maintenance = await maintainCrawlTables({
    previousDir: input.previousDir,
    buildDir,
    buildId,
    source: createCrawlSegmentSource({ prisma, client, bucket, abortSignal }),
    erased,
    now: new Date(),
    budget: crawlDayBudget(input.budgetMs),
    abortSignal,
  });
  const fold = await foldCrawlInbox({
    lakeDir: input.lakeDir,
    buildDir,
    buildId,
    loadErased: () => Promise.resolve(erased),
    abortSignal,
  });
  input.onProgress({ phase: "erasing-crawl" });
  const erasure = await runCrawlErasureStep({
    prisma,
    buildDir,
    buildId,
    segmentBudget: REBUILD_RAW_ERASURE_SEGMENT_BUDGET,
    objects: () => createS3RawErasureObjects({ client, bucket, abortSignal }),
    rollUp: false,
    abortSignal,
  });
  input.onProgress({ phase: "rolling-up-meta" });
  const rollup = await rollUpOrKeepMeta({
    previousDir: input.previousDir,
    buildDir,
    buildId,
    now: new Date(),
    pendingDays: maintenance.pendingDays,
    erasedSince: async (generatedAt) =>
      await crawlErasedSince(prisma, generatedAt),
    abortSignal,
  });
  if (maintenance.rebuiltDays.length > 0) {
    logger.info(
      `Rebuild re-derived crawl days ${maintenance.rebuiltDays.join(", ")}; ${maintenance.pendingDays.length.toString()} days still missing, compacted ${maintenance.compactedDays.length.toString()}, expired ${maintenance.expiredDays.length.toString()}`,
    );
  }
  logger.info(describeMetaRollup(rollup.summary));
  return {
    segments: maintenance.segments + fold.summary.segments,
    rows: sumCrawlRowCounts(maintenance.rows, fold.summary.rows),
    pendingDays: maintenance.pendingDays,
    markPublished: async () => {
      publishCrawlDayMetrics(maintenance);
      await erasure.markPublished();
      await removeCrawlInboxSegments(fold.consumed);
    },
  };
}
