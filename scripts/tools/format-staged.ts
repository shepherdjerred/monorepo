import { run } from "../lib/run.ts";
import { existingFiles } from "../misc/migration-core.ts";
import { lstat } from "node:fs/promises";

export async function formattingFiles(
  paths: readonly string[],
): Promise<string[]> {
  const existing = await existingFiles(paths);
  const checks = await Promise.all(
    existing.map(async (path) => {
      const metadata = await lstat(path);
      return { path, symbolicLink: metadata.isSymbolicLink() };
    }),
  );
  // Check regular source files rather than passing symlink aliases
  // (such as CLAUDE.md -> AGENTS.md) directly to the formatter CLI.
  return checks
    .filter(({ symbolicLink }) => !symbolicLink)
    .map(({ path }) => path);
}

export async function checkStagedFormatting(
  paths: string[],
  runner: typeof run = run,
): Promise<void> {
  const files = await formattingFiles(paths);
  if (files.length === 0) {
    console.log("format-staged: no existing staged files to check");
    return;
  }
  await runner([
    "bunx",
    "--no-install",
    "oxfmt",
    "--check",
    "--no-error-on-unmatched-pattern",
    ...files,
  ]);
}

if (import.meta.main) {
  await checkStagedFormatting(Bun.argv.slice(2));
}
