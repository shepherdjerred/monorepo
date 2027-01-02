import path from "node:path";

import { trackedExistingFiles } from "../../lib/tracked-files.ts";

export const REPO_ROOT = path.resolve(import.meta.dir, "..", "..", "..");

export type FileCheckResult = {
  readonly checked: number;
  readonly failures: readonly string[];
};

/** Validate shared text hygiene: no CRLF, final newline, no tabs, no trailing whitespace. */
export function validateTextHygiene(content: string): {
  readonly normalized: string;
  readonly error?: string;
} {
  const normalized = content.startsWith("\u{FEFF}")
    ? content.slice(1)
    : content;
  if (normalized.includes("\r\n")) {
    return { normalized, error: "CRLF line endings are not allowed" };
  }
  if (normalized.length > 0 && !normalized.endsWith("\n")) {
    return { normalized, error: "missing final newline" };
  }
  const lines = normalized.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    const lineNumber = (index + 1).toString();
    if (line.includes("\t")) {
      return {
        normalized,
        error: `line ${lineNumber}: forbidden tab character`,
      };
    }
    if (/[ \t]+$/u.test(line)) {
      return { normalized, error: `line ${lineNumber}: trailing whitespace` };
    }
  }
  return { normalized };
}

/** Run a file-check CLI script against one target and return exit code and stderr. */
export async function runCliFileCheck(
  scriptPath: string,
  targetPath: string,
): Promise<{ readonly exitCode: number; readonly stderr: string }> {
  const proc = Bun.spawn([process.execPath, scriptPath, targetPath], {
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const stderr = await new Response(proc.stderr).text();
  return { exitCode: await proc.exited, stderr };
}

type FileValidator = (
  content: string,
  filePath: string,
) => Promise<string | undefined> | string | undefined;

/** Run `validate` across `files` in parallel and return sorted failure messages. */
export async function checkFileContents(
  files: readonly string[],
  validate: FileValidator,
  rootDir = REPO_ROOT,
): Promise<FileCheckResult> {
  const failures: string[] = [];
  await Promise.all(
    files.map(async (file) => {
      const fullPath = path.isAbsolute(file) ? file : path.join(rootDir, file);
      const content = await Bun.file(fullPath).text();
      const problem = await validate(content, file);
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
  readonly validate: FileValidator;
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

/** Log a `FileCheckResult` in the standard root-check CLI format and return its exit code. */
export function reportFileCheckResult(
  name: string,
  result: FileCheckResult,
  options?: {
    readonly fixHint?: string;
    readonly io?: {
      readonly log: (line: string) => void;
      readonly error: (line: string) => void;
    };
  },
): number {
  const io = options?.io ?? { log: console.log, error: console.error };
  if (result.failures.length > 0) {
    for (const failure of result.failures) {
      io.error(`FAIL ${failure}`);
    }
    const suffix = options?.fixHint === undefined ? "" : `. ${options.fixHint}`;
    io.error(
      `\n${name}: FAIL (${result.failures.length.toString()} of ${result.checked.toString()} files)${suffix}`,
    );
    return 1;
  }
  io.log(`${name}: OK (${result.checked.toString()} files)`);
  return 0;
}
