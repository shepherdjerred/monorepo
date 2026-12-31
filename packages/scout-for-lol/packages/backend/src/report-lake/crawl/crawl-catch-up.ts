import { mkdir, unlink } from "node:fs/promises";
import path from "node:path";
import configuration from "#src/configuration.ts";
import type { UnscopedPrismaClient } from "#src/database/tenancy/unscoped.ts";
import { createLogger } from "#src/logger.ts";
import { rollUpOrKeepMeta } from "#src/meta/meta-rollup.ts";
import { readBuildFingerprint } from "#src/report-lake/build-manifest.ts";
import { withCompactionLock } from "#src/report-lake/compaction-lock.ts";
import {
  publishCompactionMetrics,
  publishCrawlDayMetrics,
  writeCompactionManifest,
  type PublishedSummary,
} from "#src/report-lake/compaction-publish.ts";
import type { CrawlCatchUpLimits } from "#src/report-lake/compaction-types.ts";
import {
  catchUpCrawlTables,
  crawlDayBudget,
  type CrawlMaintenanceSummary,
} from "#src/report-lake/crawl/crawl-day-passes.ts";
import {
  crawlErasedSince,
  createCrawlSegmentSource,
  loadErasedPuuidHashes,
} from "#src/report-lake/crawl/crawl-sources.ts";
import { withUnpublishedBuildCleanup } from "#src/report-lake/fold/unpublished-build.ts";
import { linkTreeContents } from "#src/report-lake/link-tree.ts";
import {
  buildDirPath,
  gcOldBuilds,
  newBuildId,
  readCurrentBuildDir,
  replaceBuild,
} from "#src/report-lake/paths.ts";
import { lakeSchemaFingerprint } from "#src/report-lake/schema.ts";
import { createS3Client } from "#src/storage/s3-client.ts";

/**
 * The passes that follow a full rebuild which ran out of its crawl budget.
 *
 * A rebuild of an empty lake, or one after a crawl schema change, has up to 42
 * crawl days to read again. It publishes with the newest ones; each pass here
 * hardlinks the published build, adds more missing days and publishes again.
 * The published ledger is the only progress record, so a pass that fails or is
 * interrupted costs that pass alone, and the next rebuild continues from it.
 */

const logger = createLogger("report-lake-crawl-catch-up");
const GC_KEEP_BUILDS = 2;

/** A pass writes crawl rows only; like a fold's, its counts are what it added. */
function passSummary(
  buildId: string,
  crawl: CrawlMaintenanceSummary,
): PublishedSummary {
  return {
    buildId,
    tier: "rebuild",
    matchRows: 0,
    rawDocumentRows: 0,
    matchTeamRows: 0,
    matchTeamBanRows: 0,
    prematchRows: 0,
    accountRows: 0,
    rankChangeRows: 0,
    competitionRankHistoryRows: 0,
    timelineEventRows: 0,
    timelineEventParticipantRows: 0,
    timelineParticipantFrameRows: 0,
    timelineCoverageRows: 0,
    laneResultRows: 0,
    laneResultIncompleteCheckpoints: 0,
    skippedMatches: 0,
    skippedPrematches: 0,
    skippedCompetitionRankHistory: 0,
    skippedTimelines: 0,
    crawl: { segments: crawl.segments, rows: crawl.rows },
  };
}

async function runCatchUpPass(input: {
  prisma: UnscopedPrismaClient;
  lakeDir: string;
  days: readonly string[];
  budgetMs: number;
  abortSignal: AbortSignal;
}): Promise<string[]> {
  const { prisma, lakeDir, abortSignal } = input;
  abortSignal.throwIfAborted();
  const bucket = configuration.s3BucketName;
  if (bucket === undefined) {
    throw new Error(
      "S3_BUCKET_NAME not configured — cannot read crawl segments from S3.",
    );
  }
  const currentDir = await readCurrentBuildDir(lakeDir);
  if (
    currentDir === undefined ||
    (await readBuildFingerprint(currentDir)) !== lakeSchemaFingerprint()
  ) {
    throw new Error(
      "The published report lake is not the one this rebuild published; refusing to add crawl days to it",
    );
  }
  const budget = crawlDayBudget(input.budgetMs);
  const buildId = newBuildId();
  const buildDir = buildDirPath(lakeDir, buildId);
  await mkdir(buildDir, { recursive: true });
  return await withUnpublishedBuildCleanup(buildDir, async (markPublished) => {
    await linkTreeContents(currentDir, buildDir);
    // Break the hardlink: writing in place would change the published build.
    await unlink(path.join(buildDir, "manifest.json"));
    const crawl = await catchUpCrawlTables({
      buildDir,
      buildId,
      days: input.days,
      source: createCrawlSegmentSource({
        prisma,
        client: createS3Client(),
        bucket,
        abortSignal,
      }),
      erased: await loadErasedPuuidHashes(prisma),
      now: new Date(),
      budget,
      abortSignal,
    });
    await rollUpOrKeepMeta({
      previousDir: currentDir,
      buildDir,
      buildId,
      now: new Date(),
      pendingDays: crawl.pendingDays,
      erasedSince: async (generatedAt) =>
        await crawlErasedSince(prisma, generatedAt),
      abortSignal,
    });
    const summary = passSummary(buildId, crawl);
    await writeCompactionManifest(buildDir, summary);
    await replaceBuild(lakeDir, buildId, currentDir, abortSignal);
    markPublished();
    publishCompactionMetrics(summary);
    publishCrawlDayMetrics(crawl);
    await gcOldBuilds(lakeDir, GC_KEEP_BUILDS);
    logger.info(
      `Catch-up published build ${buildId} with crawl days ${crawl.rebuiltDays.join(", ")}; ${crawl.pendingDays.length.toString()} days still missing`,
    );
    return crawl.pendingDays;
  });
}

/**
 * Run passes until no day is missing or the job's time is up. Running out of
 * time is not a failure: the days left are logged, counted in
 * `report_lake_crawl_days`, and read by the next rebuild.
 */
export async function catchUpCrawlDays(input: {
  prisma: UnscopedPrismaClient;
  lakeDir: string;
  /** When the job started, which the limits count from. */
  startedAt: number;
  pendingDays: readonly string[];
  limits: CrawlCatchUpLimits;
  onPass?: (pendingDays: number) => void;
  abortSignal?: AbortSignal | undefined;
}): Promise<string[]> {
  const { limits, startedAt } = input;
  let pending = [...input.pendingDays];
  if (pending.length === 0) return pending;
  const hardStop = AbortSignal.timeout(
    Math.max(1, startedAt + limits.hardStopMs - Date.now()),
  );
  const abortSignal = AbortSignal.any([
    hardStop,
    ...(input.abortSignal === undefined ? [] : [input.abortSignal]),
  ]);
  try {
    while (pending.length > 0) {
      const remainingMs = startedAt + limits.stopMs - Date.now();
      if (remainingMs <= 0) break;
      input.onPass?.(pending.length);
      const days = pending;
      pending = await withCompactionLock(
        async () =>
          await runCatchUpPass({
            prisma: input.prisma,
            lakeDir: input.lakeDir,
            days,
            budgetMs: Math.min(limits.passMs, remainingMs),
            abortSignal,
          }),
      );
    }
  } catch (error) {
    if (hardStop.aborted && abortSignal.reason === hardStop.reason) {
      throw new Error(
        `Crawl catch-up was still running ${(limits.hardStopMs / 60_000).toString()} minutes after the job started; published days are kept and ${pending.length.toString()} are missing`,
        { cause: error },
      );
    }
    throw error;
  }
  if (pending.length > 0) {
    logger.warn(
      `Crawl catch-up stopped at its time limit with ${pending.length.toString()} days missing (${pending.join(", ")}); the next rebuild continues`,
    );
  }
  return pending;
}
