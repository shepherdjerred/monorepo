import path from "node:path";
import { rm, writeFile } from "node:fs/promises";
import type { LinkCheckFileActivities } from "#shared/loud-failures/links.ts";
import { checkLinks } from "./links.ts";

function probe(root: string) {
  return async () => {
    const file = path.join(root, `write-check-${crypto.randomUUID()}`);
    try {
      await writeFile(file, "", { flag: "wx" });
    } finally {
      await rm(file, { force: true });
    }
  };
}

/** Writes and removes one small file in each library's own control folder. */
export function createWritableCheck(
  controlRoots: Readonly<Record<"movies" | "tv", string>>,
): LinkCheckFileActivities {
  return {
    checkMediaLibraryWritable: () =>
      checkLinks({
        "movie library": probe(controlRoots.movies),
        "TV library": probe(controlRoots.tv),
      }),
  };
}
