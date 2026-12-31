import path from "node:path";
import {
  reportLakeCompactionRowsTotal,
  reportLakeCrawlDays,
  reportLakeLaneCheckpointIncompleteTotal,
  reportLakeLastPublishTimestamp,
} from "#src/metrics/reports/report-lake.ts";
import { lakeSchemaFingerprint } from "#src/report-lake/schema.ts";
import {
  CRAWL_LAKE_TABLES,
  crawlSchemaFingerprint,
} from "#src/report-lake/crawl/crawl-lake-schema.ts";
import type { CrawlRowCounts } from "#src/report-lake/crawl/crawl-parquet-writer.ts";

export type CompactionSummary = {
  buildId: string;
  tier: "fold" | "rebuild";
  matchRows: number;
  rawDocumentRows?: number;
  matchTeamRows: number;
  matchTeamBanRows: number;
  prematchRows: number;
  accountRows: number;
  rankChangeRows: number;
  competitionRankHistoryRows: number;
  timelineEventRows: number;
  timelineEventParticipantRows: number;
  timelineParticipantFrameRows: number;
  timelineCoverageRows: number;
  /** Rows derived into `lane_results` (a fold's re-derivations, or all). */
  laneResultRows: number;
  /** Derived matches whose 15:00 frame omits a participant. */
  laneResultIncompleteCheckpoints: number;
  skippedMatches: number;
  skippedPrematches: number;
  skippedCompetitionRankHistory: number;
  skippedTimelines: number;
  /** Crawl segments folded or re-derived into this build, and their rows. */
  crawl: { segments: number; rows: CrawlRowCounts };
  durationMs: number;
  /**
   * Crawl days this build still lacks, newest first, for the catch-up. Like
   * `durationMs`, never written to the build's manifest.
   */
  pendingCrawlDays: string[];
};

/** The part of a summary that is stored in the build and counted in metrics. */
export type PublishedSummary = Omit<
  CompactionSummary,
  "durationMs" | "pendingCrawlDays"
>;

export async function writeCompactionManifest(
  buildDir: string,
  summary: PublishedSummary,
): Promise<void> {
  await Bun.write(
    path.join(buildDir, "manifest.json"),
    JSON.stringify(
      {
        ...summary,
        schemaFingerprint: lakeSchemaFingerprint(),
        crawlSchemaFingerprint: crawlSchemaFingerprint(),
        builtAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
}

export function publishCrawlDayMetrics(days: {
  completeDays: number;
  pendingDays: readonly string[];
}): void {
  reportLakeCrawlDays.set({ status: "complete" }, days.completeDays);
  reportLakeCrawlDays.set({ status: "missing" }, days.pendingDays.length);
}

export function publishCompactionMetrics(summary: PublishedSummary): void {
  for (const [table, rows] of [
    ["raw_documents", summary.rawDocumentRows ?? 0],
    ["matches", summary.matchRows],
    ["match_teams", summary.matchTeamRows],
    ["match_team_bans", summary.matchTeamBanRows],
    ["prematch", summary.prematchRows],
    ["accounts", summary.accountRows],
    ["rank_changes", summary.rankChangeRows],
    ["competition_rank_history", summary.competitionRankHistoryRows],
    ["timeline_events", summary.timelineEventRows],
    ["timeline_event_participants", summary.timelineEventParticipantRows],
    ["timeline_participant_frames", summary.timelineParticipantFrameRows],
    ["timeline_coverage", summary.timelineCoverageRows],
    ["lane_results", summary.laneResultRows],
  ] as const) {
    reportLakeCompactionRowsTotal.inc({ table, tier: summary.tier }, rows);
  }
  for (const table of CRAWL_LAKE_TABLES) {
    reportLakeCompactionRowsTotal.inc(
      { table, tier: summary.tier },
      summary.crawl.rows[table],
    );
  }
  reportLakeLaneCheckpointIncompleteTotal.inc(
    { tier: summary.tier },
    summary.laneResultIncompleteCheckpoints,
  );
  reportLakeLastPublishTimestamp.set({ tier: summary.tier }, Date.now() / 1000);
}
