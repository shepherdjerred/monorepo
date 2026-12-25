import { crawlRetentionCutoffDay } from "#src/report-lake/crawl/crawl-lake-schema.ts";
import {
  crawlManifestIsCurrent,
  emptyCrawlManifest,
  readCrawlManifest,
  writeCrawlManifest,
  type CrawlManifest,
} from "#src/report-lake/crawl/crawl-manifest.ts";
import {
  emptyCrawlSegmentTally,
  type CrawlSegmentTally,
} from "#src/report-lake/crawl/crawl-fold.ts";
import {
  applyCrawlRetention,
  carryCrawlTables,
  compactCrawlDay,
  rebuildCrawlDay,
} from "#src/report-lake/crawl/crawl-maintenance.ts";
import { sumCrawlRowCounts } from "#src/report-lake/crawl/crawl-parquet-writer.ts";
import type { ErasedPuuidHashes } from "#src/report-lake/crawl/crawl-rows.ts";
import type { CrawlSegmentSource } from "#src/report-lake/crawl/crawl-sources.ts";

/**
 * The two runs over a build's crawl days: the nightly rebuild's step, and the
 * catch-up pass that continues it. Both re-derive missing days newest first
 * within a budget, using the per-day operations of `crawl-maintenance.ts`.
 */

export type CrawlMaintenanceSummary = CrawlSegmentTally & {
  carried: boolean;
  /** Days re-derived from their raw segments, newest first. */
  rebuiltDays: string[];
  /**
   * Days that still lack a committed segment because the budget ran out,
   * newest first. Each keeps whatever rows it was carried with.
   */
  pendingDays: string[];
  /** Retained days whose every committed segment the build now holds. */
  completeDays: number;
  compactedDays: string[];
  partialDays: string[];
  expiredDays: string[];
};

/**
 * How long a run may keep starting day rebuilds. It is asked between days, so
 * a day is always finished or not started, and a run always rebuilds at least
 * one missing day.
 */
export type CrawlDayBudget = { exhausted: () => boolean };

export function crawlDayBudget(durationMs: number): CrawlDayBudget {
  const stopAt = Date.now() + durationMs;
  return { exhausted: () => Date.now() >= stopAt };
}

type CrawlDaysInput = {
  buildDir: string;
  buildId: string;
  source: CrawlSegmentSource;
  erased: ErasedPuuidHashes;
  now: Date;
  budget?: CrawlDayBudget | undefined;
  abortSignal?: AbortSignal | undefined;
};

function utcDay(now: Date): string {
  return now.toISOString().slice(0, 10);
}

async function compactDayInto(
  input: CrawlDaysInput,
  day: string,
  summary: CrawlMaintenanceSummary,
): Promise<void> {
  const compaction = await compactCrawlDay({
    buildDir: input.buildDir,
    buildId: input.buildId,
    day,
    erased: input.erased,
    abortSignal: input.abortSignal,
  });
  if (compaction.compacted) summary.compactedDays.push(day);
  if (compaction.partialsWritten) summary.partialDays.push(day);
  summary.erasedMatches += compaction.erasedMatches;
}

/**
 * Re-derive every candidate day whose ledger lacks a committed segment, newest
 * first, until the budget is spent. A completed day is compacted at once, so
 * the budget covers all the work a day needs.
 */
async function rebuildMissingDays(
  input: CrawlDaysInput,
  manifest: CrawlManifest,
  summary: CrawlMaintenanceSummary,
  isCandidate: (day: string) => boolean,
): Promise<void> {
  const committed = Map.groupBy(
    await input.source.segmentsSince(crawlRetentionCutoffDay(input.now)),
    (segment) => segment.dt,
  );
  const missing = [...committed]
    .filter(([day, segments]) => {
      if (!isCandidate(day)) return false;
      const ledger = new Set(manifest.days[day]);
      return segments.some((segment) => !ledger.has(segment.sha256));
    })
    .toSorted(([left], [right]) => right.localeCompare(left));
  for (const [day, segments] of missing) {
    if (summary.rebuiltDays.length > 0 && input.budget?.exhausted() === true) {
      summary.pendingDays.push(day);
      continue;
    }
    const tally = await rebuildCrawlDay({
      buildDir: input.buildDir,
      buildId: input.buildId,
      day,
      manifest,
      segments,
      source: input.source,
      erased: input.erased,
      abortSignal: input.abortSignal,
    });
    summary.rebuiltDays.push(day);
    summary.segments += tally.segments;
    summary.erasedMatches += tally.erasedMatches;
    summary.invalidMatches += tally.invalidMatches;
    summary.rows = sumCrawlRowCounts(summary.rows, tally.rows);
    if (day < utcDay(input.now)) await compactDayInto(input, day, summary);
  }
  summary.completeDays = committed.size - summary.pendingDays.length;
}

function emptyMaintenanceSummary(carried: boolean): CrawlMaintenanceSummary {
  return {
    ...emptyCrawlSegmentTally(),
    carried,
    rebuiltDays: [],
    pendingDays: [],
    completeDays: 0,
    compactedDays: [],
    partialDays: [],
    expiredDays: [],
  };
}

/**
 * The nightly rebuild's crawl step, run inside its new build:
 *
 * 1. hardlink the previous build's crawl tables when their crawl schema is
 *    current (otherwise start empty and re-derive every retained day);
 * 2. re-derive, newest first and within `budget`, the retained days whose
 *    ledger lacks a committed segment — an inbox write that never landed, an
 *    empty lake, or a crawl schema change;
 * 3. drop days past retention;
 * 4. compact every completed day still in fold fragments, and derive the
 *    daily meta partials of every completed day that lacks current ones.
 */
export async function maintainCrawlTables(
  input: CrawlDaysInput & { previousDir: string | undefined },
): Promise<CrawlMaintenanceSummary> {
  const carried = await carryCrawlTables(input.previousDir, input.buildDir);
  const manifest = carried ?? emptyCrawlManifest();
  const summary = emptyMaintenanceSummary(carried !== undefined);
  await rebuildMissingDays(input, manifest, summary, () => true);

  summary.expiredDays = await applyCrawlRetention({
    buildDir: input.buildDir,
    manifest,
    now: input.now,
  });

  const today = utcDay(input.now);
  for (const day of Object.keys(manifest.days).toSorted()) {
    if (day >= today || summary.rebuiltDays.includes(day)) continue;
    await compactDayInto(input, day, summary);
  }

  if (carried !== undefined || Object.keys(manifest.days).length > 0) {
    await writeCrawlManifest(input.buildDir, manifest);
  }
  return summary;
}

/**
 * One catch-up pass over the days an earlier run left pending, inside a build
 * that already hardlinks the published one. Only those days are considered:
 * a segment the crawl committed since then reaches the lake through the inbox.
 */
export async function catchUpCrawlTables(
  input: CrawlDaysInput & { days: readonly string[] },
): Promise<CrawlMaintenanceSummary> {
  const manifest =
    (await readCrawlManifest(input.buildDir)) ?? emptyCrawlManifest();
  if (!crawlManifestIsCurrent(manifest)) {
    throw new Error(
      `Published crawl tables are at crawl schema ${manifest.crawlSchemaFingerprint}; refusing to add days at another schema`,
    );
  }
  const summary = emptyMaintenanceSummary(true);
  const days = new Set(input.days);
  await rebuildMissingDays(input, manifest, summary, (day) => days.has(day));
  if (summary.rebuiltDays.length > 0) {
    await writeCrawlManifest(input.buildDir, manifest);
  }
  return summary;
}
