import { mkdir, rm, unlink } from "node:fs/promises";
import path from "node:path";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import configuration from "#src/configuration.ts";
import { createLogger } from "#src/logger.ts";
import {
  publishCompactionMetrics,
  writeCompactionManifest,
  type CompactionSummary as PublishedCompactionSummary,
} from "#src/report-lake/compaction-publish.ts";
type CompactionSummary = PublishedCompactionSummary;
import { NdjsonFileWriter } from "#src/report-lake/ndjson-writer.ts";
import { copyNdjsonToParquet } from "#src/report-lake/parquet/copy-ndjson.ts";
import { createS3Client } from "#src/storage/s3-client.ts";
import { readBuildFingerprint } from "#src/report-lake/build-manifest.ts";
import { lakeSchemaStatus } from "#src/report-lake/schema.ts";
import {
  buildDirLaneResultInputs,
  writeLaneResultsParquet,
} from "#src/report-lake/lane-results/derive-lane-results.ts";
import {
  populateMatchesFromS3,
  populatePrematchFromS3,
} from "#src/report-lake/rebuild-sources.ts";
import { writeCompetitionRankHistoryParquet } from "#src/report-lake/rank-history-compaction.ts";
import {
  buildDirPath,
  gcOldBuilds,
  newBuildId,
  publishBuild,
  readCurrentBuildDir,
} from "#src/report-lake/paths.ts";
import {
  MATCH_TEAM_BAN_LAKE_COLUMNS,
  MATCH_LAKE_COLUMNS,
  MATCH_TEAM_LAKE_COLUMNS,
  PREMATCH_LAKE_COLUMNS,
} from "@scout-for-lol/data";
import { RAW_DOCUMENT_LAKE_COLUMNS } from "@scout-for-lol/data/model/reports/raw-document-lake-columns.ts";
import { removeFoldedStagingFiles } from "#src/report-lake/staging.ts";
import {
  reclaimAbandonedPendingGenerations,
  removeRebuiltGenerations,
  snapshotStagingGenerations,
} from "#src/report-lake/staging/generations.ts";
import { withMaintenanceDuckDBConnection } from "#src/reports/duckdb/instance.ts";
import { writeAccountsParquet } from "#src/report-lake/compact-accounts.ts";
import { rebuildTimelineParquet } from "#src/report-lake/timeline-compaction.ts";
import type {
  CompactionOptions,
  ReportLakeProgress,
} from "#src/report-lake/compaction-types.ts";
import { foldCrawlInbox } from "#src/report-lake/crawl/crawl-fold.ts";
import { removeCrawlInboxSegments } from "#src/report-lake/crawl/crawl-inbox.ts";
import { rollUpMeta } from "#src/meta/meta-rollup.ts";
import { maintainCrawlTables } from "#src/report-lake/crawl/crawl-maintenance.ts";
import { sumCrawlRowCounts } from "#src/report-lake/crawl/crawl-parquet-writer.ts";
import {
  createCrawlSegmentSource,
  loadErasedPuuidHashes,
} from "#src/report-lake/crawl/crawl-sources.ts";
import {
  REBUILD_RAW_ERASURE_SEGMENT_BUDGET,
  runCrawlErasureStep,
} from "#src/report-lake/crawl/crawl-erasure-step.ts";
import { createS3RawErasureObjects } from "#src/report-lake/crawl/crawl-raw-erasure-store.ts";

const logger = createLogger("report-lake-rebuild");
const GC_KEEP_BUILDS = 2;
const REBUILD_TIMEOUT_MINUTES = 45;

export async function rebuildReportLake(
  prisma: ExtendedPrismaClient,
  lakeDir: string,
  startedAt: number,
  options: Pick<CompactionOptions, "onProgress" | "abortSignal"> = {},
): Promise<CompactionSummary> {
  const { abortSignal } = options;
  let phase = "reading-s3";
  function onProgress(progress: ReportLakeProgress): void {
    phase =
      progress.table === undefined
        ? progress.phase
        : `${progress.phase}/${progress.table}`;
    options.onProgress?.(progress);
  }
  const currentDir = await readCurrentBuildDir(lakeDir);
  // A rebuild replaces a build at the current schema or at the one declared
  // predecessor (see LAKE_PREDECESSOR_SCHEMA_FINGERPRINT). Readers keep using
  // the published build and staging until CURRENT switches, so migrating
  // from the predecessor never takes the lake offline.
  if (
    currentDir !== undefined &&
    lakeSchemaStatus(await readBuildFingerprint(currentDir)) === "unknown"
  ) {
    throw new Error(
      "Published report lake has an unknown schema; refusing to rebuild before its physical layout is established",
    );
  }
  const timeoutMs = REBUILD_TIMEOUT_MINUTES * 60 * 1000;
  const deadlineAt = Date.now() + timeoutMs;
  const budget = AbortSignal.timeout(timeoutMs);
  const deadline = AbortSignal.any([
    budget,
    ...(abortSignal === undefined ? [] : [abortSignal]),
  ]);
  deadline.throwIfAborted();
  const remainingTimeoutMs = (): number => Math.max(1, deadlineAt - Date.now());
  const buildId = newBuildId();
  const buildDir = buildDirPath(lakeDir, buildId);
  await mkdir(buildDir, { recursive: true });
  await reclaimAbandonedPendingGenerations(lakeDir);
  const stagingSnapshot = await snapshotStagingGenerations(lakeDir);
  const rebuiltSources = new Set<string>();
  const writers: NdjsonFileWriter[] = [];
  const createWriter = (file: string) => {
    const writer = new NdjsonFileWriter(file, undefined, deadline);
    writers.push(writer);
    return writer;
  };
  let published = false;

  try {
    const matchesTmp = path.join(buildDir, "matches.ndjson.tmp");
    const matchWriter = createWriter(matchesTmp);
    const rawTmp = path.join(buildDir, "raw-documents.ndjson.tmp");
    const rawWriter = createWriter(rawTmp);
    const matchTeamsTmp = path.join(buildDir, "match-teams.ndjson.tmp");
    const matchTeamWriter = createWriter(matchTeamsTmp);
    const matchTeamBansTmp = path.join(buildDir, "match-team-bans.ndjson.tmp");
    const matchTeamBanWriter = createWriter(matchTeamBansTmp);
    const foldedMatchIds = new Set<string>();
    const prematchTmp = path.join(buildDir, "prematch.ndjson.tmp");
    const prematchWriter = createWriter(prematchTmp);
    const foldedPrematchIds = new Set<string>();
    const foldedRankHistoryIds = new Set<string>();

    const bucket = configuration.s3BucketName;
    if (bucket === undefined) {
      throw new Error(
        "S3_BUCKET_NAME not configured — cannot rebuild the report lake from S3.",
      );
    }
    const client = createS3Client();
    deadline.throwIfAborted();
    const skippedMatches = await populateMatchesFromS3({
      client,
      bucket,
      writer: matchWriter,
      rawWriter,
      teamWriter: matchTeamWriter,
      teamBanWriter: matchTeamBanWriter,
      foldedIds: foldedMatchIds,
      foldedSources: rebuiltSources,
      abortSignal: deadline,
      onProgress: (progress) => {
        onProgress({ phase: "reading-s3", table: "matches", ...progress });
      },
    });
    deadline.throwIfAborted();
    const skippedPrematches = await populatePrematchFromS3({
      client,
      bucket,
      writer: prematchWriter,
      rawWriter,
      foldedIds: foldedPrematchIds,
      foldedSources: rebuiltSources,
      abortSignal: deadline,
      onProgress: (progress) => {
        onProgress({ phase: "reading-s3", table: "prematch", ...progress });
      },
    });
    deadline.throwIfAborted();
    const timelines = await rebuildTimelineParquet({
      client,
      bucket,
      buildDir,
      rawWriter,
      foldedSources: rebuiltSources,
      abortSignal: deadline,
      timeoutMs: remainingTimeoutMs(),
      onProgress: (progress) => {
        onProgress({
          phase: "reading-s3",
          table: "timeline_coverage",
          ...progress,
        });
      },
    });
    deadline.throwIfAborted();
    await matchWriter.close();
    await matchTeamWriter.close();
    await matchTeamBanWriter.close();
    await prematchWriter.close();
    await rawWriter.close();
    onProgress({
      phase: "writing-parquet",
      files: foldedMatchIds.size + foldedPrematchIds.size,
      rows: matchWriter.rows + prematchWriter.rows,
      skipped: skippedMatches + skippedPrematches,
    });

    try {
      await withMaintenanceDuckDBConnection(
        async (session) => {
          const tables = [
            ["raw_documents", rawWriter, RAW_DOCUMENT_LAKE_COLUMNS],
            ["matches", matchWriter, MATCH_LAKE_COLUMNS],
            ["match_teams", matchTeamWriter, MATCH_TEAM_LAKE_COLUMNS],
            [
              "match_team_bans",
              matchTeamBanWriter,
              MATCH_TEAM_BAN_LAKE_COLUMNS,
            ],
            ["prematch", prematchWriter, PREMATCH_LAKE_COLUMNS],
          ] as const;
          for (const [table, writer, columns] of tables) {
            if (writer.rows === 0) continue;
            onProgress({ phase: "writing-parquet", table, rows: writer.rows });
            await copyNdjsonToParquet(session, {
              sourcePath: writer.filePath,
              outputDirectory: path.join(buildDir, table),
              columns,
              partitionByMonth: true,
            });
          }
        },
        { timeoutMs: remainingTimeoutMs(), abortSignal: deadline },
      );
    } finally {
      await unlink(matchesTmp);
      await unlink(matchTeamsTmp);
      await unlink(matchTeamBansTmp);
      await unlink(prematchTmp);
      await unlink(rawTmp);
    }

    deadline.throwIfAborted();
    const laneResults = await writeLaneResultsParquet({
      buildDir,
      inputs: await buildDirLaneResultInputs(buildDir),
      scope: "all",
      derivedAt: new Date(),
      timeoutMs: remainingTimeoutMs(),
      abortSignal: deadline,
    });
    onProgress({ phase: "deriving-lane-results", rows: laneResults.rows });

    deadline.throwIfAborted();
    onProgress({ phase: "writing-accounts" });
    const accountRows = await writeAccountsParquet(prisma, buildDir, deadline);
    onProgress({ phase: "writing-accounts", rows: accountRows });
    onProgress({ phase: "writing-rank-history" });
    deadline.throwIfAborted();
    const rankHistory = await writeCompetitionRankHistoryParquet({
      buildDir,
      foldedIds: foldedRankHistoryIds,
      foldedSources: rebuiltSources,
      abortSignal: deadline,
      timeoutMs: remainingTimeoutMs(),
    });
    onProgress({
      phase: "writing-rank-history",
      table: "competition_rank_history",
      files: foldedRankHistoryIds.size,
      rows: rankHistory.rows,
      skipped: rankHistory.skipped,
    });
    deadline.throwIfAborted();
    onProgress({ phase: "maintaining-crawl" });
    const erased = await loadErasedPuuidHashes(prisma);
    const crawlMaintenance = await maintainCrawlTables({
      previousDir: currentDir,
      buildDir,
      buildId,
      source: createCrawlSegmentSource({
        prisma,
        client,
        bucket,
        abortSignal: deadline,
      }),
      erased,
      now: new Date(),
      abortSignal: deadline,
    });
    const crawlFold = await foldCrawlInbox({
      lakeDir,
      buildDir,
      buildId,
      loadErased: () => Promise.resolve(erased),
      abortSignal: deadline,
    });
    onProgress({ phase: "erasing-crawl" });
    const crawlErasure = await runCrawlErasureStep({
      prisma,
      buildDir,
      buildId,
      segmentBudget: REBUILD_RAW_ERASURE_SEGMENT_BUDGET,
      objects: () =>
        createS3RawErasureObjects({ client, bucket, abortSignal: deadline }),
      rollUp: false,
      abortSignal: deadline,
    });
    onProgress({ phase: "rolling-up-meta" });
    const metaRollup = await rollUpMeta({
      buildDir,
      buildId,
      now: new Date(),
      abortSignal: deadline,
    });
    if (crawlMaintenance.rebuiltDays.length > 0) {
      logger.info(
        `Rebuild re-derived crawl days ${crawlMaintenance.rebuiltDays.join(", ")}; compacted ${crawlMaintenance.compactedDays.length.toString()}, expired ${crawlMaintenance.expiredDays.length.toString()}`,
      );
    }
    logger.info(
      `Meta roll-up ${metaRollup.written ? `wrote ${metaRollup.slices.toString()} slices for ${metaRollup.champions.toString()} champions from ${metaRollup.days.toString()} days` : "found no partials"}`,
    );
    deadline.throwIfAborted();

    const summary = {
      rawDocumentRows: rawWriter.rows,
      buildId,
      tier: "rebuild" as const,
      matchRows: matchWriter.rows,
      matchTeamRows: matchTeamWriter.rows,
      matchTeamBanRows: matchTeamBanWriter.rows,
      prematchRows: prematchWriter.rows,
      accountRows,
      competitionRankHistoryRows: rankHistory.rows,
      timelineEventRows: timelines.eventRows,
      timelineEventParticipantRows: timelines.eventParticipantRows,
      timelineParticipantFrameRows: timelines.participantFrameRows,
      timelineCoverageRows: timelines.coverageRows,
      laneResultRows: laneResults.rows,
      laneResultIncompleteCheckpoints: laneResults.incompleteCheckpointMatches,
      skippedMatches,
      skippedPrematches,
      skippedCompetitionRankHistory: rankHistory.skipped,
      skippedTimelines: timelines.skipped,
      crawl: {
        segments: crawlMaintenance.segments + crawlFold.summary.segments,
        rows: sumCrawlRowCounts(crawlMaintenance.rows, crawlFold.summary.rows),
      },
    };
    onProgress({ phase: "publishing" });
    await writeCompactionManifest(buildDir, summary);
    await publishBuild(lakeDir, buildId, deadline);
    published = true;
    publishCompactionMetrics(summary);
    await crawlErasure.markPublished();
    await removeCrawlInboxSegments(crawlFold.consumed);
    await removeFoldedStagingFiles(lakeDir, "matches", foldedMatchIds);
    await removeFoldedStagingFiles(lakeDir, "match_teams", foldedMatchIds);
    await removeFoldedStagingFiles(lakeDir, "match_team_bans", foldedMatchIds);
    await removeFoldedStagingFiles(lakeDir, "prematch", foldedPrematchIds);
    await removeFoldedStagingFiles(
      lakeDir,
      "competition_rank_history",
      foldedRankHistoryIds,
    );
    for (const table of [
      "timeline_events",
      "timeline_event_participants",
      "timeline_participant_frames",
      "timeline_coverage",
    ] as const) {
      await removeFoldedStagingFiles(lakeDir, table, timelines.foldedIds);
    }
    await removeRebuiltGenerations(stagingSnapshot, rebuiltSources);
    await gcOldBuilds(lakeDir, GC_KEEP_BUILDS);

    const durationMs = Date.now() - startedAt;
    logger.info(
      `Rebuild (s3) published build ${buildId} (${matchWriter.rows.toString()} match rows, ${prematchWriter.rows.toString()} prematch rows, ${skippedMatches.toString()} skipped) in ${durationMs.toString()}ms`,
    );
    return { ...summary, durationMs };
  } catch (error) {
    if (published) throw error;
    if (budget.aborted && deadline.reason === budget.reason) {
      throw new Error(
        `Report lake rebuild exceeded its ${REBUILD_TIMEOUT_MINUTES.toString()}-minute deadline during ${phase} (elapsed ${(Date.now() - startedAt).toString()} ms)`,
        { cause: error },
      );
    }
    abortSignal?.throwIfAborted();
    throw error;
  } finally {
    if (!published) {
      await Promise.all(writers.map(async (writer) => writer.abort()));
      await rm(buildDir, { recursive: true, force: true });
    }
  }
}
