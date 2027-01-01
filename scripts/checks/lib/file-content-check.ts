import path from "node:path";

import { trackedExistingFiles } from "../../lib/tracked-files.ts";

export const REPO_ROOT = path.resolve(import.meta.dir, "..", "..", "..");

export type FileCheckResult = {
  readonly checked: number;
  readonly failures: readonly string[];
};

/** Run `validate` across `files` in parallel and return sorted failure messages. */
export async function checkFileContents(
  files: readonly string[],
  validate: (content: string) => string | undefined,
  rootDir = REPO_ROOT,
): Promise<FileCheckResult> {
  const failures: string[] = [];
  await Promise.all(
    files.map(async (file) => {
      const fullPath = path.isAbsolute(file) ? file : path.join(rootDir, file);
      const content = await Bun.file(fullPath).text();
      const problem = validate(content);
      if (problem !== undefined) {
        failures.push(`${file}: ${problem}`);
      }
    }),
  );
  failures.sort();
  return { checked: files.length, failures };
}

/** Discover matching tracked files, guard against vacuity, and validate each file. */
export async function checkRepositoryFiles(options: {
  readonly name: string;
  readonly label: string;
  readonly isCandidate: (filePath: string) => boolean;
  readonly validate: (content: string) => string | undefined;
  readonly trackedFiles?: readonly string[] | undefined;
  readonly rootDir?: string | undefined;
}): Promise<FileCheckResult> {
  const tracked = options.trackedFiles ?? (await trackedExistingFiles());
  const files = tracked.filter((file) => options.isCandidate(file)).toSorted();
  if (files.length === 0) {
    throw new Error(
      `${options.name}: no ${options.label} files found; the discovery rules are broken`,
    );
  }
  return checkFileContents(files, options.validate, options.rootDir);
}
