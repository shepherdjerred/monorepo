import type { UnscopedPrismaClient } from "#src/database/tenancy/unscoped.ts";
import type { ReportLakeStagingTable } from "#src/report-lake/staging.ts";

export type ReportLakeProgress = {
  phase: string;
  table?: ReportLakeStagingTable;
  files?: number;
  rows?: number;
  skipped?: number;
};

/** How long a full rebuild and its catch-up may spend on missing crawl days. */
export type CrawlCatchUpLimits = {
  /** The rebuild itself, and each catch-up pass, stops starting days after this. */
  passMs: number;
  /** No pass or day starts this long after the job started. */
  stopMs: number;
  /** A pass still running this long after the job started is aborted. */
  hardStopMs: number;
};

const MINUTE_MS = 60_000;

/**
 * The stops sit inside the lake Activity's 2-hour start-to-close timeout: the
 * last day started before `stopMs` finishes and publishes well before
 * `hardStopMs`, which still leaves time to fail with a clear error.
 */
export const CRAWL_CATCH_UP_LIMITS: CrawlCatchUpLimits = {
  passMs: 15 * MINUTE_MS,
  stopMs: 105 * MINUTE_MS,
  hardStopMs: 115 * MINUTE_MS,
};

export type CompactionOptions = {
  prisma?: UnscopedPrismaClient;
  lakeDir?: string;
  onProgress?: (progress: ReportLakeProgress) => void;
  abortSignal?: AbortSignal;
  /** Tests shorten these; production uses `CRAWL_CATCH_UP_LIMITS`. */
  crawlLimits?: CrawlCatchUpLimits;
};
