import { mkdir, unlink } from "node:fs/promises";
import path from "node:path";
import { unscopedPrisma as defaultPrisma } from "#src/database/tenancy/unscoped.ts";
import { readBuildFingerprint } from "#src/report-lake/build-manifest.ts";
import { createLogger } from "#src/logger.ts";
import { withCompactionLock } from "#src/report-lake/compaction-lock.ts";
import {
  publishCompactionMetrics,
  writeCompactionManifest,
  type CompactionSummary as PublishedCompactionSummary,
} from "#src/report-lake/compaction-publish.ts";
type CompactionSummary = PublishedCompactionSummary;
import { lakeSchemaFingerprint } from "#src/report-lake/schema.ts";
import {
  buildDirPath,
  ensureLakeScaffold,
  gcOldBuilds,
  newBuildId,
  readCurrentBuildDir,
  replaceBuild,
  resolveLakeDir,
} from "#src/report-lake/paths.ts";
import {
  removeFoldedStagingFiles,
  type ReportLakeStagingTable,
} from "#src/report-lake/staging.ts";
import {
  reclaimAbandonedPendingGenerations,
  removeFoldedGenerations,
  projectionKey,
  snapshotStagingGenerations,
} from "#src/report-lake/staging/generations.ts";
import { writeDatabaseTables } from "#src/report-lake/parquet/database-tables.ts";
import { linkTreeContents } from "#src/report-lake/link-tree.ts";
import {
  CRAWL_CATCH_UP_LIMITS,
  type CompactionOptions,
} from "#src/report-lake/compaction-types.ts";
import { catchUpCrawlDays } from "#src/report-lake/crawl/crawl-catch-up.ts";
import { writeFoldParquet } from "#src/report-lake/fold-parquet.ts";
import {
  readStagingRows,
  validateStagingSnapshot,
} from "#src/report-lake/read-staging-rows.ts";
import { rebuildReportLake } from "#src/report-lake/rebuild-report-lake.ts";
import { withUnpublishedBuildCleanup } from "#src/report-lake/fold/unpublished-build.ts";
import { foldCrawlInbox } from "#src/report-lake/crawl/crawl-fold.ts";
import { removeCrawlInboxSegments } from "#src/report-lake/crawl/crawl-inbox.ts";
import { loadErasedPuuidHashes } from "#src/report-lake/crawl/crawl-sources.ts";
import {
  FOLD_RAW_ERASURE_SEGMENT_BUDGET,
  runCrawlErasureStep,
} from "#src/report-lake/crawl/crawl-erasure-step.ts";
import { createConfiguredRawErasureObjects } from "#src/report-lake/crawl/crawl-raw-erasure-store.ts";
import {
  buildDirLaneResultInputs,
  stagedLaneResultScope,
  writeLaneResultsParquet,
} from "#src/report-lake/lane-results/derive-lane-results.ts";

const logger = createLogger("report-lake-compactor");

const GC_KEEP_BUILDS = 2;
/** The same budget a fold gives each staged table's Parquet COPY. */
const LANE_RESULTS_FOLD_TIMEOUT_MS = 30 * 60 * 1000;

/**
 * Tier 1 — fold: hardlink the current build, add staged rows as fold
 * parquet files, fold the crawl inbox into the crawl tables, refresh the
 * accounts snapshot, publish. Cost scales with
 * the staging backlog (typically a handful of matches), never with total
 * lake size. Falls back to a full rebuild when the lake has never been
 * compacted.
 */
export async function runReportLakeFold(
  options: CompactionOptions = {},
): Promise<CompactionSummary> {
  return await withCompactionLock(async () => {
    options.abortSignal?.throwIfAborted();
    const startedAt = Date.now();
    const prisma = options.prisma ?? defaultPrisma;
    const lakeDir = options.lakeDir ?? resolveLakeDir();
    options.onProgress?.({ phase: "scaffolding" });
    await ensureLakeScaffold(lakeDir);

    const currentDir = await readCurrentBuildDir(lakeDir);
    if (currentDir === undefined) {
      logger.info("No published build yet; folding via full rebuild");
      return await rebuildReportLake(prisma, lakeDir, startedAt, options);
    }

    // A fold hardlinks the published build's parquet and appends fold files
    // written at the same physical column set. Reject incompatible builds
    // before creating mixed-schema Parquet.
    const publishedFingerprint = await readBuildFingerprint(currentDir);
    if (publishedFingerprint !== lakeSchemaFingerprint()) {
      throw new Error(
        `Published report lake has an unknown schema (${publishedFingerprint ?? "unrecorded"}); refusing to fold before its physical layout is established`,
      );
    }

    const buildId = newBuildId();
    const buildDir = buildDirPath(lakeDir, buildId);
    await mkdir(buildDir, { recursive: true });
    return await withUnpublishedBuildCleanup(
      buildDir,
      async (markPublished) => {
        await linkTreeContents(currentDir, buildDir);
        try {
          await unlink(path.join(buildDir, "manifest.json"));
        } catch {
          // A build without a manifest is unusual but not worth failing over.
        }

        await reclaimAbandonedPendingGenerations(lakeDir);
        const validated = await validateStagingSnapshot(
          await snapshotStagingGenerations(lakeDir),
        );
        const read = async (table: ReportLakeStagingTable) =>
          await readStagingRows(lakeDir, table, {
            onProgress: options.onProgress,
            ...(options.abortSignal === undefined
              ? {}
              : { abortSignal: options.abortSignal }),
            snapshot: validated.snapshot,
            skippedGenerations: validated.skippedByTable.get(table) ?? 0,
          });
        const stagedMatches = await read("matches");
        const stagedRawDocuments = await read("raw_documents");
        await writeFoldParquet({
          buildDir,
          buildId,
          table: "raw_documents",
          staged: stagedRawDocuments,
          abortSignal: options.abortSignal,
        });
        const stagedPrematches = await read("prematch");
        const stagedMatchTeams = await read("match_teams");
        const stagedMatchTeamBans = await read("match_team_bans");
        const stagedRankHistory = await read("competition_rank_history");
        const stagedTimelineEvents = await read("timeline_events");
        const stagedTimelineEventParticipants = await read(
          "timeline_event_participants",
        );
        const stagedTimelineParticipantFrames = await read(
          "timeline_participant_frames",
        );
        const stagedTimelineCoverage = await read("timeline_coverage");
        await writeFoldParquet({
          buildDir,
          buildId,
          table: "matches",
          staged: stagedMatches,
          abortSignal: options.abortSignal,
        });
        await writeFoldParquet({
          buildDir,
          buildId,
          table: "match_teams",
          staged: stagedMatchTeams,
          abortSignal: options.abortSignal,
        });
        await writeFoldParquet({
          buildDir,
          buildId,
          table: "match_team_bans",
          staged: stagedMatchTeamBans,
          abortSignal: options.abortSignal,
        });
        await writeFoldParquet({
          buildDir,
          buildId,
          table: "prematch",
          staged: stagedPrematches,
          abortSignal: options.abortSignal,
        });
        await writeFoldParquet({
          buildDir,
          buildId,
          table: "competition_rank_history",
          staged: stagedRankHistory,
          abortSignal: options.abortSignal,
        });
        await writeFoldParquet({
          buildDir,
          buildId,
          table: "timeline_events",
          staged: stagedTimelineEvents,
          abortSignal: options.abortSignal,
        });
        await writeFoldParquet({
          buildDir,
          buildId,
          table: "timeline_event_participants",
          staged: stagedTimelineEventParticipants,
          abortSignal: options.abortSignal,
        });
        await writeFoldParquet({
          buildDir,
          buildId,
          table: "timeline_participant_frames",
          staged: stagedTimelineParticipantFrames,
          abortSignal: options.abortSignal,
        });
        await writeFoldParquet({
          buildDir,
          buildId,
          table: "timeline_coverage",
          staged: stagedTimelineCoverage,
          abortSignal: options.abortSignal,
        });
        // Re-derive every match a staged match or timeline row names, so a
        // timeline folded after its match replaces the timeline-less rows.
        const laneResults = await writeLaneResultsParquet({
          buildDir,
          inputs: await buildDirLaneResultInputs(buildDir),
          scope: stagedLaneResultScope([
            stagedMatches,
            stagedTimelineParticipantFrames,
            stagedTimelineCoverage,
          ]),
          derivedAt: new Date(),
          foldBuildId: buildId,
          timeoutMs: LANE_RESULTS_FOLD_TIMEOUT_MS,
          abortSignal: options.abortSignal,
        });
        options.onProgress?.({ phase: "folding-crawl" });
        const crawlFold = await foldCrawlInbox({
          lakeDir,
          buildDir,
          buildId,
          loadErased: async () => await loadErasedPuuidHashes(prisma),
          abortSignal: options.abortSignal,
        });
        options.onProgress?.({ phase: "erasing-crawl" });
        const crawlErasure = await runCrawlErasureStep({
          prisma,
          buildDir,
          buildId,
          segmentBudget: FOLD_RAW_ERASURE_SEGMENT_BUDGET,
          objects: () => createConfiguredRawErasureObjects(options.abortSignal),
          abortSignal: options.abortSignal,
        });
        const tables = await writeDatabaseTables(
          prisma,
          buildDir,
          options.abortSignal,
        );
        options.onProgress?.({ phase: "publishing", rows: tables.accountRows });

        const summary = {
          buildId,
          tier: "fold" as const,
          matchRows: stagedMatches.rows,
          rawDocumentRows: stagedRawDocuments.rows,
          matchTeamRows: stagedMatchTeams.rows,
          matchTeamBanRows: stagedMatchTeamBans.rows,
          prematchRows: stagedPrematches.rows,
          ...tables,
          competitionRankHistoryRows: stagedRankHistory.rows,
          timelineEventRows: stagedTimelineEvents.rows,
          timelineEventParticipantRows: stagedTimelineEventParticipants.rows,
          timelineParticipantFrameRows: stagedTimelineParticipantFrames.rows,
          timelineCoverageRows: stagedTimelineCoverage.rows,
          laneResultRows: laneResults.rows,
          laneResultIncompleteCheckpoints:
            laneResults.incompleteCheckpointMatches,
          skippedMatches: stagedMatches.skipped,
          skippedPrematches: stagedPrematches.skipped,
          skippedCompetitionRankHistory: stagedRankHistory.skipped,
          skippedTimelines:
            stagedTimelineEvents.skipped +
            stagedTimelineEventParticipants.skipped +
            stagedTimelineParticipantFrames.skipped +
            stagedTimelineCoverage.skipped,
          crawl: {
            segments: crawlFold.summary.segments,
            rows: crawlFold.summary.rows,
          },
        };
        await writeCompactionManifest(buildDir, summary);
        await replaceBuild(lakeDir, buildId, currentDir, options.abortSignal);
        markPublished();
        publishCompactionMetrics(summary);
        await crawlErasure.markPublished();
        await removeCrawlInboxSegments(crawlFold.consumed);
        await removeFoldedStagingFiles(
          lakeDir,
          "matches",
          stagedMatches.foldedIds,
        );
        await removeFoldedStagingFiles(
          lakeDir,
          "raw_documents",
          stagedRawDocuments.foldedIds,
        );
        await removeFoldedStagingFiles(
          lakeDir,
          "match_teams",
          stagedMatchTeams.foldedIds,
        );
        await removeFoldedStagingFiles(
          lakeDir,
          "match_team_bans",
          stagedMatchTeamBans.foldedIds,
        );
        await removeFoldedStagingFiles(
          lakeDir,
          "prematch",
          stagedPrematches.foldedIds,
        );
        await removeFoldedStagingFiles(
          lakeDir,
          "competition_rank_history",
          stagedRankHistory.foldedIds,
        );
        await removeFoldedStagingFiles(
          lakeDir,
          "timeline_events",
          stagedTimelineEvents.foldedIds,
        );
        await removeFoldedStagingFiles(
          lakeDir,
          "timeline_event_participants",
          stagedTimelineEventParticipants.foldedIds,
        );
        await removeFoldedStagingFiles(
          lakeDir,
          "timeline_participant_frames",
          stagedTimelineParticipantFrames.foldedIds,
        );
        await removeFoldedStagingFiles(
          lakeDir,
          "timeline_coverage",
          stagedTimelineCoverage.foldedIds,
        );
        await removeFoldedGenerations(
          validated.snapshot,
          new Set(
            validated.snapshot.selected.map((generation) =>
              projectionKey(generation.projectionKind, generation.naturalId),
            ),
          ),
        );
        await gcOldBuilds(lakeDir, GC_KEEP_BUILDS);

        const durationMs = Date.now() - startedAt;
        logger.info(
          `Fold published build ${buildId} (+${stagedMatches.rows.toString()} match rows, +${stagedPrematches.rows.toString()} prematch rows, +${stagedRankHistory.rows.toString()} rank-history rows) in ${durationMs.toString()}ms`,
        );
        return { ...summary, durationMs, pendingCrawlDays: [] };
      },
    );
  });
}

/**
 * Tier 2 — full rebuild by enumerating the canonical raw JSON from S3. The
 * recovery and consolidation path: picks up schema changes, squashes fold-file
 * fragmentation, and re-derives the entire lake from scratch.
 */
export async function runReportLakeRebuild(
  options: CompactionOptions = {},
): Promise<CompactionSummary> {
  return await withCompactionLock(async () => {
    options.abortSignal?.throwIfAborted();
    const prisma = options.prisma ?? defaultPrisma;
    const lakeDir = options.lakeDir ?? resolveLakeDir();
    options.onProgress?.({ phase: "scaffolding" });
    await ensureLakeScaffold(lakeDir);
    return await rebuildReportLake(prisma, lakeDir, Date.now(), options);
  });
}

/**
 * One scheduled lake job: a fold or a rebuild, then the crawl days a full
 * rebuild left missing. A fold rebuilds too when no build is published yet; an
 * ordinary fold or nightly rebuild leaves nothing pending and stops there.
 *
 * A caller that must return as soon as the lake is readable, such as the boot
 * fold, calls `runReportLakeFold` instead.
 */
export async function runReportLakeJob(
  kind: "fold" | "rebuild",
  options: CompactionOptions = {},
): Promise<CompactionSummary> {
  const startedAt = Date.now();
  const summary = await (kind === "fold"
    ? runReportLakeFold(options)
    : runReportLakeRebuild(options));
  const pendingCrawlDays = await catchUpCrawlDays({
    prisma: options.prisma ?? defaultPrisma,
    lakeDir: options.lakeDir ?? resolveLakeDir(),
    startedAt,
    pendingDays: summary.pendingCrawlDays,
    limits: options.crawlLimits ?? CRAWL_CATCH_UP_LIMITS,
    onPass: (days) => {
      options.onProgress?.({ phase: "catching-up-crawl", files: days });
    },
    abortSignal: options.abortSignal,
  });
  return { ...summary, pendingCrawlDays };
}
