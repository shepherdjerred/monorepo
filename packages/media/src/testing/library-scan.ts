import type { LibraryScanSummary } from "#shared/system/contract.ts";
import {
  adoptCollectedLibraryFiles,
  collectLibraryDiskFiles,
  type LibraryCollectOptions,
} from "#automation/library-scan.ts";
import type { CatalogResolver } from "#automation/library-scan/parse.ts";
import type { LibraryScanDatabase } from "#automation/library-scan/store.ts";

/** Runs both halves of a scan in one process. */
export async function scanMediaLibrary(
  db: LibraryScanDatabase,
  options: LibraryCollectOptions & { resolveCatalog?: CatalogResolver } = {},
): Promise<LibraryScanSummary> {
  const files = await collectLibraryDiskFiles(options);
  return await adoptCollectedLibraryFiles(db, files, options);
}
