import type { CollectedLibraryDiskFile } from "#shared/library-scan/contract.ts";
import type { ResolvedCatalogTarget } from "./parse.ts";
import type { LibraryScanDatabase } from "./store.ts";

/** The movie or show folder that owns a file, or the file itself when it sits in the root. */
function titleFolder(root: string, absolutePath: string): string {
  const [first = ""] = absolutePath.slice(root.length).split("/");
  return root + first;
}

function rootOf(file: CollectedLibraryDiskFile): string {
  return file.absolutePath.slice(0, -file.relativePath.length);
}

/**
 * Reads the identity Media already holds for each title folder. A rescan must
 * keep it: a folder named only "Silo" matches several TMDB series, and
 * searching again could move an adopted show onto a different one.
 */
export async function loadRecordedTargets(
  db: Pick<LibraryScanDatabase, "libraryAsset" | "mediaItem">,
  files: readonly CollectedLibraryDiskFile[],
): Promise<(file: CollectedLibraryDiskFile) => ResolvedCatalogTarget | null> {
  const roots = [...new Set(files.map((file) => rootOf(file)))];
  if (roots.length === 0) return () => null;
  const assets = await db.libraryAsset.findMany({
    where: {
      owned: true,
      state: "published",
      editionRootId: { not: null },
      OR: roots.map((root) => ({ path: { startsWith: root } })),
    },
    select: { path: true, editionRootId: true },
  });
  const rootIds = assets.flatMap((asset) => asset.editionRootId ?? []);
  const items = await db.mediaItem.findMany({
    where: { id: { in: [...new Set(rootIds)] } },
    select: { id: true, tmdbId: true, title: true, year: true },
  });
  const itemById = new Map(items.map((item) => [item.id, item]));

  const targets = new Map<string, Map<number, ResolvedCatalogTarget>>();
  for (const asset of assets) {
    const item = itemById.get(asset.editionRootId ?? "");
    const root = roots.find((candidate) => asset.path.startsWith(candidate));
    if (root === undefined || typeof item?.tmdbId !== "number") continue;
    const folder = titleFolder(root, asset.path);
    const known =
      targets.get(folder) ?? new Map<number, ResolvedCatalogTarget>();
    known.set(item.tmdbId, {
      tmdbId: item.tmdbId,
      title: item.title,
      year: item.year,
    });
    targets.set(folder, known);
  }
  return (file) => {
    const known = targets.get(titleFolder(rootOf(file), file.absolutePath));
    // A folder holding two titles says nothing about which one a file belongs to.
    if (known?.size !== 1) return null;
    return [...known.values()][0] ?? null;
  };
}
