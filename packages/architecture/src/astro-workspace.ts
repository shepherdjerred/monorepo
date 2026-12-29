import { readdir } from "node:fs/promises";
import path from "node:path";

/** Directories never walked when scanning or staging source roots. */
export const SKIPPED_DIRS = new Set(["node_modules", ".venv"]);

export type CruiseWorkspace = {
  /** Base directory to pass to dependency-cruiser (`packageRoot` when no `.astro` files exist). */
  baseDir: string;
  /** True when `.astro` files were staged into a temporary workspace. */
  staged: boolean;
  /** Map any synthetic `.astro.ts` path back to its real `.astro` path. */
  restorePath: (modulePath: string) => string;
};

async function hasAstroFilesInDir(directory: string): Promise<boolean> {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      if (SKIPPED_DIRS.has(entry.name)) continue;
      if (await hasAstroFilesInDir(path.join(directory, entry.name))) {
        return true;
      }
    } else if (entry.name.endsWith(".astro")) {
      return true;
    }
  }
  return false;
}

async function hasAstroFiles(
  packageRoot: string,
  roots: readonly string[],
): Promise<boolean> {
  for (const root of roots) {
    if (await hasAstroFilesInDir(path.join(packageRoot, root))) return true;
  }
  return false;
}

/**
 * Run a dependency-cruiser operation with `.astro` file support.
 *
 * When the roots contain no `.astro` files, runs directly against `packageRoot`
 * with zero overhead and without loading the Astro staging module. When
 * `.astro` files are present, lazily loads `#src/astro.ts` to stage the roots
 * into a temporary directory where each `foo.astro` is written as
 * `foo.astro.ts`, then maps synthetic paths back to `.astro` after the cruise.
 */
export async function withAstroWorkspace<T>(
  options: {
    packageRoot: string;
    roots: readonly string[];
    tsConfigFileName: string;
  },
  run: (workspace: CruiseWorkspace) => Promise<T>,
): Promise<T> {
  const { packageRoot, roots } = options;
  if (!(await hasAstroFiles(packageRoot, roots))) {
    return run({
      baseDir: packageRoot,
      staged: false,
      restorePath: (modulePath) => modulePath,
    });
  }
  const { stageAstroWorkspace } = await import("#src/astro.ts");
  return stageAstroWorkspace(options, run);
}
