import { run } from "../lib/run.ts";
import { trackedExistingFiles } from "../lib/tracked-files.ts";

/**
 * Every tracked Go file outside `sandbox/` (personal scratch, excluded from
 * repo-wide gates) is formatted with the formatters in the root
 * `.golangci.yml` (gofumpt, goimports), including trees with no `go.mod`.
 */
export function isGoFormatCandidate(path: string): boolean {
  return path.endsWith(".go") && !path.startsWith("sandbox/");
}

export async function checkGoFormatting(deps?: {
  readonly run?: typeof run;
}): Promise<void> {
  const exec = deps?.run ?? run;
  const trackedFiles = await trackedExistingFiles(["*.go"], exec);
  const files = trackedFiles.filter((path) => isGoFormatCandidate(path));
  // Non-vacuity guard: this repository ships Go, so an empty list means the
  // discovery pattern broke, not that there is nothing to format.
  if (files.length === 0) {
    throw new Error(
      "golangci-fmt: no Go files found; the discovery pattern is broken",
    );
  }
  // Exits 1 and prints the diff when any file is not formatted.
  await exec(["golangci-lint", "fmt", "--diff", ...files]);
}

if (import.meta.main) {
  await checkGoFormatting();
}
