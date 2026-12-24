import type { TmdbClient } from "#integrations/tmdb.ts";
import type { CollectedLibraryDiskFile } from "#shared/library-scan/contract.ts";
import type { LibraryScanSummary } from "#shared/system/contract.ts";
import { adoptCollectedLibraryFiles } from "#automation/library-scan.ts";
import { createTmdbCatalogResolver } from "./adapters.ts";
import type { LibraryScanDatabase } from "./store.ts";

/** Lists the disk through Temporal, then adopts the files into PostgreSQL. */
export function createLibraryScanner(
  db: LibraryScanDatabase,
  temporal: {
    collectLibraryDiskFiles: () => Promise<CollectedLibraryDiskFile[]>;
  },
  tmdb: TmdbClient,
): () => Promise<LibraryScanSummary> {
  return async () =>
    await adoptCollectedLibraryFiles(
      db,
      await temporal.collectLibraryDiskFiles(),
      { resolveCatalog: createTmdbCatalogResolver(tmdb) },
    );
}
