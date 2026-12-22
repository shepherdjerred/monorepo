import path from "node:path";
import { writeFile } from "node:fs/promises";
import type { FileContext } from "#automation/files/types.ts";
import type { Database } from "#infrastructure/database.ts";
import { verifyStaticPlexIgnoreMarkers } from "#filesystem/operations-io.ts";

export type TestPlexExclusionMarkers = {
  libraryRoot: "/data/movies" | "/data/tv";
  controlRoot: "/data/movies/.media-control" | "/data/tv/.media-control";
  rootMarkerAfter: string;
  controlMarkerAfter: string;
};

const STATIC_MARKERS: readonly TestPlexExclusionMarkers[] = [
  {
    libraryRoot: "/data/movies",
    controlRoot: "/data/movies/.media-control",
    rootMarkerAfter: ".media-control/*\n",
    controlMarkerAfter: "*\n",
  },
  {
    libraryRoot: "/data/tv",
    controlRoot: "/data/tv/.media-control",
    rootMarkerAfter: ".media-control/*\n",
    controlMarkerAfter: "*\n",
  },
];

/** Install static `.plexignore` markers in the disposable namespace and validate them on every use. */
export async function configureTestExclusion(
  files: FileContext,
  _ownerId?: string,
  _serverMachineId?: string,
) {
  for (const kind of ["movies", "tv"] as const) {
    files.roots[kind] = {
      ...files.roots[kind],
      controlPolicy: "plex-excluded",
    };
    await writeFile(
      path.join(files.roots[kind].library, ".plexignore"),
      ".media-control/*\n",
    );
    await writeFile(path.join(files.roots[kind].control, ".plexignore"), "*\n");
  }
  files.verifyPlexExclusion = async (roots) => {
    const kind =
      roots.library === files.roots.movies.library
        ? "movies"
        : roots.library === files.roots.tv.library
          ? "tv"
          : null;
    if (kind === null || roots.control !== files.roots[kind].control)
      throw new Error("Native fixture exclusion targets another namespace");
    await verifyStaticPlexIgnoreMarkers(roots);
  };
}

/** Static `.plexignore` marker definitions for disposable fixtures (replaces retired DB exclusion proofs). */
export function grantTestExclusionProofs(
  _db?: Database,
  _ownerId?: string,
  _serverMachineId = "server",
): Promise<TestPlexExclusionMarkers[]> {
  return Promise.resolve([...STATIC_MARKERS]);
}
