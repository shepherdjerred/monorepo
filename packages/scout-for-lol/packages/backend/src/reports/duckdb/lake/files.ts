import type { CrawlLakeFiles } from "#src/reports/duckdb/lake/crawl-files.ts";
import type { DuckDbColumnType } from "@scout-for-lol/data";
import type { LakeSqlFragment } from "#src/reports/duckdb/lake/sql-fragment-types.ts";

/** One table of the main store, as a read built it. */
export type MainStoreRows = {
  table: string;
  tracked: LakeSqlFragment | undefined;
  /** Every match ID the main store has. */
  trackedMatchIds: LakeSqlFragment | undefined;
  columns: Readonly<Record<string, DuckDbColumnType>>;
  predicate: LakeSqlFragment;
};

/** The games a person saved for themselves, as one read sees them. */
export type PersonalLakeFiles = {
  readonly paths: readonly string[];
  /** The main store's rows, plus the saved ones this read may see. */
  readonly addTo: (main: MainStoreRows) => LakeSqlFragment | undefined;
};

/**
 * Opens a person's saved games for one read. Made by `personalGamesReader`
 * (`personal-files.ts`) and passed in by the page that wants them, so the
 * lake's other readers never load that code.
 */
export type PersonalGamesReader = (
  lakeDir: string,
) => Promise<PersonalLakeFiles>;

/** Paths captured together for one report-lake query attempt. */
export type LakeFiles = {
  matchesParquet: string[];
  matchesStaging: string[];
  matchTeamsParquet: string[];
  matchTeamsStaging: string[];
  matchTeamBansParquet: string[];
  matchTeamBansStaging: string[];
  prematchParquet: string[];
  prematchStaging: string[];
  accountsParquet: string | undefined;
  competitionRankHistoryParquet: string[];
  competitionRankHistoryStaging: string[];
  timelineEventsParquet: string[];
  timelineEventsStaging: string[];
  timelineEventParticipantsParquet: string[];
  timelineEventParticipantsStaging: string[];
  timelineParticipantFramesParquet: string[];
  timelineParticipantFramesStaging: string[];
  timelineCoverageParquet: string[];
  timelineCoverageStaging: string[];
  /** Derived at fold and rebuild only, so it has no staging files. */
  laneResultsParquet: string[];
  /** The crawl tables of the same build; read only by the `all` population. */
  crawl: CrawlLakeFiles;
  /**
   * SHA-256 hashes of erased players whose lake erasure has not published yet
   * (`ErasedPuuid.lakeErasedAt` null), read before the build. Every crawl
   * branch drops each match naming one of them at query time
   * (`crawl-union.ts`), so an erased player disappears from global reads the
   * moment the erasure is recorded, before any file is rewritten.
   */
  crawlTombstones: readonly string[];
  /** Games people saved for themselves; only for a read that passed their reader. */
  personal?: PersonalLakeFiles | undefined;
};
