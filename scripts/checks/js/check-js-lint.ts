#!/usr/bin/env bun
/**
 * Lints every tracked first-party `.js`, `.mjs`, and `.cjs` file outside
 * `sandbox/` with `oxlint --disable-nested-config --deny-warnings`.
 *
 * Workspace `oxlint.config.ts` files ignore `*.js`/`*.mjs`/`*.cjs` by default
 * because type-aware TypeScript rules require typed sources; this root gate
 * ensures every first-party JavaScript file in the repository is still linted
 * with zero warnings allowed.
 *
 *   bun run check-js-lint
 */

import { fileURLToPath } from "node:url";
import path from "node:path";
import { z } from "zod";

import { type FileCheckResult, REPO_ROOT } from "../lib/file-content-check.ts";
import { trackedExistingFiles } from "../../lib/tracked-files.ts";
import { extensionOf } from "../../tools/quality-ratchet-files.ts";

export const JS_EXTENSIONS: ReadonlySet<string> = new Set(["js", "mjs", "cjs"]);

const OxlintJsonOutputSchema = z.object({
  diagnostics: z.array(
    z.object({
      message: z.string(),
      code: z.string().optional(),
      severity: z.string(),
      filename: z.string(),
      labels: z
        .array(
          z.object({
            span: z.object({
              line: z.number(),
              column: z.number(),
            }),
          }),
        )
        .optional(),
    }),
  ),
});

/** Resolve the pinned `oxlint` CLI entry point from `@shepherdjerred/root-scripts`. */
export function resolveOxlintBin(): string {
  const pkgPath = fileURLToPath(import.meta.resolve("oxlint/package.json"));
  return path.join(path.dirname(pkgPath), "bin", "oxlint");
}

/** True when `filePath` is a tracked first-party JavaScript file that must pass JS lint. */
export function isJsLintCandidate(filePath: string): boolean {
  if (
    filePath.startsWith("sandbox/") ||
    filePath.startsWith("packages/discord-video-stream/") ||
    filePath.startsWith("packages/dotfiles/dot_agents/skills/") ||
    filePath.includes("/generated/")
  ) {
    return false;
  }
  const extension = extensionOf(filePath);
  return extension !== undefined && JS_EXTENSIONS.has(extension);
}

export function parseOxlintOutput(
  stdout: string,
  stderr: string,
  exitCode: number,
  fileCount: number,
): FileCheckResult {
  const trimmed = stdout.trim();
  if (trimmed === "") {
    if (exitCode !== 0) {
      return {
        checked: fileCount,
        failures: [
          `oxlint exited ${exitCode.toString()}: ${stderr.trim() || "no output"}`,
        ],
      };
    }
    return { checked: fileCount, failures: [] };
  }

  const parsed = OxlintJsonOutputSchema.parse(JSON.parse(trimmed));
  const failures = parsed.diagnostics
    .map((diag) => {
      const span = diag.labels?.[0]?.span;
      const location =
        span === undefined
          ? diag.filename
          : `${diag.filename}:${span.line.toString()}:${span.column.toString()}`;
      const rule = diag.code ?? "oxlint";
      return `${location} [${rule}] ${diag.message}`;
    })
    .toSorted();

  if (exitCode !== 0 && failures.length === 0) {
    failures.push(
      `oxlint exited ${exitCode.toString()}: ${stderr.trim() || "unknown error"}`,
    );
  }

  return { checked: fileCount, failures };
}

export async function checkJsFiles(
  files: readonly string[],
  rootDir = REPO_ROOT,
): Promise<FileCheckResult> {
  if (files.length === 0) {
    return { checked: 0, failures: [] };
  }

  const oxlintBin = resolveOxlintBin();
  const proc = Bun.spawn(
    [
      process.execPath,
      oxlintBin,
      "--disable-nested-config",
      "--deny-warnings",
      "--format",
      "json",
      ...files,
    ],
    {
      cwd: rootDir,
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
    },
  );
  const [stdout, stderr] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  const exitCode = await proc.exited;

  return parseOxlintOutput(stdout, stderr, exitCode, files.length);
}

export async function checkRepository(
  trackedFiles?: readonly string[],
  rootDir = REPO_ROOT,
): Promise<FileCheckResult> {
  const tracked = trackedFiles ?? (await trackedExistingFiles());
  const files = tracked.filter((file) => isJsLintCandidate(file)).toSorted();
  if (files.length === 0) {
    throw new Error(
      "check-js-lint: no JavaScript files found; the discovery rules are broken",
    );
  }
  return checkJsFiles(files, rootDir);
}

const DEFAULT_IO = {
  log: (line: string): void => {
    console.log(line);
  },
  error: (line: string): void => {
    console.error(line);
  },
};

export async function runCli(
  cliFiles: readonly string[],
  rootDir = REPO_ROOT,
  io: {
    readonly log: (line: string) => void;
    readonly error: (line: string) => void;
  } = DEFAULT_IO,
): Promise<number> {
  const { checked, failures } =
    cliFiles.length > 0
      ? await checkJsFiles(cliFiles, rootDir)
      : await checkRepository(undefined, rootDir);
  if (failures.length > 0) {
    for (const failure of failures) {
      io.error(`FAIL ${failure}`);
    }
    io.error(
      `\ncheck-js-lint: FAIL (${failures.length.toString()} diagnostics across ${checked.toString()} files)`,
    );
    return 1;
  }
  io.log(`check-js-lint: OK (${checked.toString()} files)`);
  return 0;
}

if (import.meta.main) {
  const exitCode = await runCli(process.argv.slice(2));
  if (exitCode !== 0) {
    process.exit(exitCode);
  }
}
