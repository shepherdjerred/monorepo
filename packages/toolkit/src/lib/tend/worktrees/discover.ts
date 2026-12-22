import { readdir } from "node:fs/promises";
import path from "node:path";
import { canonicalizeExistingPath } from "#lib/tend/paths.ts";
import { directoryExists } from "#lib/tend/worktrees-git.ts";

export async function discoverGitRepositories(options: {
  readonly gitDirs: readonly string[];
  readonly platform: NodeJS.Platform;
}): Promise<string[]> {
  const seenCanonical = new Set<string>();
  const repos: string[] = [];

  for (const rootDir of options.gitDirs) {
    let entries: string[];
    try {
      entries = await readdir(rootDir);
    } catch {
      continue;
    }
    for (const entry of entries.sort((a, b) => a.localeCompare(b))) {
      const candidate = path.join(rootDir, entry);
      // Only main checkouts own a `.git` directory; linked worktrees sitting
      // alongside them in `~/git` have a `.git` file pointing back to the main
      // repository and would otherwise be swept a second time.
      if (!(await directoryExists(path.join(candidate, ".git")))) {
        continue;
      }
      const canonical = await canonicalizeExistingPath(
        candidate,
        options.platform,
      );
      if (!seenCanonical.has(canonical)) {
        seenCanonical.add(canonical);
        repos.push(candidate);
      }
    }
  }
  return repos;
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = Array.from<R>({ length: items.length });
  let nextIndex = 0;
  const workerCount = Math.min(Math.max(1, limit), items.length);
  const workers = Array.from({ length: workerCount }, async () => {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      const item = items[index];
      if (item !== undefined) {
        results[index] = await fn(item);
      }
    }
  });
  await Promise.all(workers);
  return results;
}
