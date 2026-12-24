import type { LibraryScanSummary } from "#shared/system/contract.ts";

/** What a probe learned about one library file. */
export type ProbedFileFacts = {
  sizeBytes: bigint;
  mtimeMs: number;
  durationSeconds?: number;
  formatName?: string;
  videoCodec?: string;
  videoHeight?: number;
  audioLanguages?: string[];
  subtitleLanguages?: string[];
};

/** One library file as it crosses Temporal, whose JSON payloads cannot carry bigint. */
export type CollectedLibraryDiskFile = {
  kind: "movie" | "tv";
  relativePath: string;
  absolutePath: string;
  facts: Omit<ProbedFileFacts, "sizeBytes"> & { sizeBytes: string };
};

export type LibraryListing = {
  files: CollectedLibraryDiskFile[];
  /** When the listing began, as an ISO timestamp. */
  startedAt: string;
};

export type LibraryScanNetworkActivities = {
  reconcileMediaLibraryListing: (
    listing: LibraryListing,
  ) => Promise<LibraryScanSummary>;
};

export type LibraryScanFileActivities = {
  collectMediaLibraryDiskFiles: () => Promise<CollectedLibraryDiskFile[]>;
};
