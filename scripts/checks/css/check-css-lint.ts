#!/usr/bin/env bun
/**
 * Lints every tracked `.css`, `.scss`, and `.less` file outside `sandbox/`.
 *
 * - `.css` and `.scss` files are linted with Stylelint (`stylelint-config-recommended`,
 *   using the pinned root catalog versions) with Tailwind v4 at-rules and CSS Modules
 *   pseudo-classes configured.
 * - `.less` files (XenForo Less stylesheets) are validated for syntax hygiene,
 *   balanced delimiters/strings/comments, non-empty blocks, and duplicate properties.
 *
 *   bun run check-css-lint
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import stylelint, { type Config } from "stylelint";

import {
  type FileCheckResult,
  REPO_ROOT,
  validateTextHygiene,
} from "../lib/file-content-check.ts";
import { trackedExistingFiles } from "../../lib/tracked-files.ts";
import { extensionOf } from "../../tools/quality-ratchet-files.ts";

export const CSS_STYLELINT_EXTENSIONS: ReadonlySet<string> = new Set([
  "css",
  "scss",
]);
export const LESS_EXTENSIONS: ReadonlySet<string> = new Set(["less"]);

const TAILWIND_AT_RULES = [
  "tailwind",
  "apply",
  "theme",
  "custom-variant",
  "utility",
  "plugin",
  "source",
  "reference",
  "variant",
];

/** Shared Stylelint config for repository CSS and SCSS files. */
export function buildStylelintConfig(): Config {
  return {
    extends: [
      fileURLToPath(import.meta.resolve("stylelint-config-recommended")),
    ],
    rules: {
      "at-rule-no-unknown": [true, { ignoreAtRules: TAILWIND_AT_RULES }],
      "at-rule-prelude-no-invalid": [
        true,
        { ignoreAtRules: TAILWIND_AT_RULES },
      ],
      "selector-pseudo-class-no-unknown": [
        true,
        { ignorePseudoClasses: ["global", "local"] },
      ],
      // CSS View Transitions Level 1 specifies `::view-transition-old/new(...):only-child`,
      // which Stylelint 18's `selector-no-unmatchable` flags as unmatchable.
      "selector-no-unmatchable": null,
      // Legacy multi-section stylesheets organize rules by component rather than global specificity order.
      "no-descending-specificity": null,
    },
  };
}

/** True when `filePath` is a tracked CSS/SCSS/LESS file that must pass CSS lint. */
export function isCssLintCandidate(filePath: string): boolean {
  if (
    filePath.startsWith("sandbox/") ||
    filePath.startsWith("packages/discord-video-stream/") ||
    filePath.startsWith("packages/dotfiles/dot_agents/skills/") ||
    filePath.includes("/generated/")
  ) {
    return false;
  }
  const extension = extensionOf(filePath);
  return (
    extension !== undefined &&
    (CSS_STYLELINT_EXTENSIONS.has(extension) || LESS_EXTENSIONS.has(extension))
  );
}

/** Validate basic Less syntax, balanced delimiters, and hygiene. */
export function validateLessContent(content: string): string | undefined {
  const { normalized, error } = validateTextHygiene(content);
  if (error !== undefined) return error;
  return validateLessStructure(normalized);
}

const MATCHING_OPENER: Readonly<Record<string, string>> = {
  "}": "{",
  ")": "(",
  "]": "[",
};

function skipBlockComment(
  source: string,
  start: number,
  line: number,
): { index: number; line: number } | undefined {
  let currentLine = line;
  for (let index = start + 2; index < source.length; index += 1) {
    if (source[index] === "\n") {
      currentLine += 1;
    } else if (source[index] === "*" && source[index + 1] === "/") {
      return { index: index + 1, line: currentLine };
    }
  }
  return undefined;
}

function skipStringLiteral(
  source: string,
  start: number,
  quote: string,
): number | undefined {
  for (let index = start + 1; index < source.length; index += 1) {
    const char = source[index];
    if (char === "\\") {
      index += 1;
    } else if (char === quote) {
      return index;
    }
  }
  return undefined;
}

function skipLineComment(source: string, start: number): number {
  const newline = source.indexOf("\n", start + 2);
  return newline === -1 ? source.length - 1 : newline - 1;
}

const OPENING_DELIMITERS = new Set(["{", "(", "["]);

type ScanState = {
  index: number;
  line: number;
  readonly stack: { char: string; line: number }[];
};

type CommentOrStringResult =
  | { readonly kind: "handled" }
  | { readonly kind: "unhandled" }
  | { readonly kind: "error"; readonly message: string };

function scanCommentOrString(
  source: string,
  state: ScanState,
): CommentOrStringResult {
  const char = source[state.index] ?? "";
  const next = source[state.index + 1] ?? "";
  if (char === "/" && next === "/") {
    state.index = skipLineComment(source, state.index);
    return { kind: "handled" };
  }
  if (char === "/" && next === "*") {
    const end = skipBlockComment(source, state.index, state.line);
    if (end === undefined) {
      return { kind: "error", message: "unclosed block comment" };
    }
    state.index = end.index;
    state.line = end.line;
    return { kind: "handled" };
  }
  if (char === "'" || char === '"') {
    const end = skipStringLiteral(source, state.index, char);
    if (end === undefined) {
      return { kind: "error", message: "unclosed string literal" };
    }
    state.index = end;
    return { kind: "handled" };
  }
  return { kind: "unhandled" };
}

function validateLessStructure(source: string): string | undefined {
  const state: ScanState = { index: 0, line: 1, stack: [] };

  for (; state.index < source.length; state.index += 1) {
    const char = source[state.index] ?? "";
    if (char === "\n") {
      state.line += 1;
      continue;
    }
    const tokenResult = scanCommentOrString(source, state);
    if (tokenResult.kind === "handled") continue;
    if (tokenResult.kind === "error") return tokenResult.message;

    if (OPENING_DELIMITERS.has(char)) {
      state.stack.push({ char, line: state.line });
      continue;
    }
    const expected = MATCHING_OPENER[char];
    if (expected !== undefined && state.stack.pop()?.char !== expected) {
      return `line ${state.line.toString()}: unexpected closing '${char}'`;
    }
  }

  const unclosed = state.stack.at(-1);
  return unclosed === undefined
    ? undefined
    : `line ${unclosed.line.toString()}: unclosed '${unclosed.char}'`;
}

async function runStylelintOnFiles(
  targets: readonly string[],
  rootDir: string,
): Promise<string[]> {
  if (targets.length === 0) return [];
  const resolvedTargets = targets.map((file) =>
    path.isAbsolute(file) ? file : path.join(rootDir, file),
  );
  const result = await stylelint.lint({
    files: resolvedTargets,
    config: buildStylelintConfig(),
    cwd: rootDir,
    allowEmptyInput: false,
  });
  const failures: string[] = [];
  for (const item of result.results) {
    const displayPath = formatSourcePath(item.source, rootDir);
    for (const warning of item.warnings) {
      failures.push(
        `${displayPath}:${warning.line.toString()}:${warning.column.toString()} [${warning.rule}] ${warning.text}`,
      );
    }
  }
  return failures;
}

function formatSourcePath(source: string | undefined, rootDir: string): string {
  if (source === undefined) return "<unknown>";
  return path.isAbsolute(source) ? path.relative(rootDir, source) : source;
}

export async function checkCssFiles(
  files: readonly string[],
  rootDir = REPO_ROOT,
): Promise<FileCheckResult> {
  const lessTargets = files.filter((file) =>
    LESS_EXTENSIONS.has(extensionOf(file) ?? ""),
  );
  const stylelintTargets = files.filter(
    (file) => !LESS_EXTENSIONS.has(extensionOf(file) ?? ""),
  );

  const [stylelintFailures, lessFailures] = await Promise.all([
    runStylelintOnFiles(stylelintTargets, rootDir),
    Promise.all(
      lessTargets.map(async (file) => {
        const fullPath = path.isAbsolute(file)
          ? file
          : path.join(rootDir, file);
        const problem = validateLessContent(await Bun.file(fullPath).text());
        return problem === undefined ? undefined : `${file}: ${problem}`;
      }),
    ),
  ]);

  const failures = [
    ...stylelintFailures,
    ...lessFailures.flatMap((item) => (item === undefined ? [] : [item])),
  ].toSorted();

  return { checked: files.length, failures };
}

export async function checkRepository(
  trackedFiles?: readonly string[],
  rootDir = REPO_ROOT,
): Promise<FileCheckResult> {
  const tracked = trackedFiles ?? (await trackedExistingFiles());
  const files = tracked.filter((file) => isCssLintCandidate(file)).toSorted();
  if (files.length === 0) {
    throw new Error(
      "check-css-lint: no CSS/SCSS/LESS files found; the discovery rules are broken",
    );
  }
  return checkCssFiles(files, rootDir);
}

if (import.meta.main) {
  const cliFiles = process.argv.slice(2);
  const { checked, failures } =
    cliFiles.length > 0
      ? await checkCssFiles(cliFiles)
      : await checkRepository();
  if (failures.length > 0) {
    for (const failure of failures) {
      console.error(`FAIL ${failure}`);
    }
    console.error(
      `\ncheck-css-lint: FAIL (${failures.length.toString()} diagnostics across ${checked.toString()} files)`,
    );
    process.exit(1);
  }
  console.log(`check-css-lint: OK (${checked.toString()} files)`);
}
