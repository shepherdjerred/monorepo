import type { Database } from "#infrastructure/database.ts";
import type { TmdbClient } from "#integrations/tmdb.ts";
import { LIBRARY_ROOTS } from "#shared/capacity/contract.ts";
import type {
  CollectedLibraryDiskFile,
  LibraryScanNetworkActivities,
} from "#shared/library-scan/contract.ts";
import type { LibraryScanSummary } from "#shared/system/contract.ts";
import { adoptCollectedLibraryFiles } from "#automation/library-scan.ts";
import { createTmdbCatalogResolver } from "./adapters.ts";
import { settleMissingFiles } from "./missing.ts";
import type { CatalogResolver } from "./parse.ts";

/** Default roots reconciled when no explicit roots override is provided. */
export function defaultLibraryScanRoots(): readonly string[] {
  return Object.values(LIBRARY_ROOTS);
}

/** Brings PostgreSQL in line with a complete disk listing. */
export async function reconcileLibraryListing(
  db: Database,
  input: {
    files: readonly CollectedLibraryDiskFile[];
    startedAt: Date;
    roots?: readonly string[];
    resolveCatalog?: CatalogResolver;
  },
): Promise<LibraryScanSummary> {
  const { files, startedAt, resolveCatalog } = input;
  // New files first, so a replaced file hands over to its successor.
  const adopted = await adoptCollectedLibraryFiles(
    db,
    files,
    resolveCatalog === undefined ? {} : { resolveCatalog },
  );
  const missing = await settleMissingFiles(db, {
    listed: new Set(files.map((file) => file.absolutePath)),
    roots: input.roots ?? defaultLibraryScanRoots(),
    startedAt,
  });
  return {
    ...adopted,
    removedFiles: missing.removedFiles,
    errors: [...adopted.errors, ...missing.errors],
  };
}

/** Lists the disk through Temporal, then reconciles PostgreSQL with it. */
export function createLibraryScanner(
  db: Database,
  temporal: {
    collectLibraryDiskFiles: () => Promise<CollectedLibraryDiskFile[]>;
  },
  tmdb: TmdbClient,
): () => Promise<LibraryScanSummary> {
  return async () => {
    const startedAt = new Date();
    return await reconcileLibraryListing(db, {
      files: await temporal.collectLibraryDiskFiles(),
      startedAt,
      resolveCatalog: createTmdbCatalogResolver(tmdb),
    });
  };
}

export function createLibraryScanFacet(context: {
  db: Database;
  tmdb: TmdbClient;
}): LibraryScanNetworkActivities {
  return {
    reconcileMediaLibraryListing: ({ files, startedAt }) =>
      reconcileLibraryListing(context.db, {
        files,
        startedAt: new Date(startedAt),
        resolveCatalog: createTmdbCatalogResolver(context.tmdb),
      }),
  };
}
