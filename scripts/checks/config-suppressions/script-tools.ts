/**
 * Relaxations written as commands rather than config: flags that loosen a
 * linter in a package's lint scripts or in a `scripts/tools` wrapper, and the
 * workspaces the compliance check exempts from a required script.
 *
 * Commands are split on shell separators and whitespace; the linter is the
 * first word of a segment that names one, and only flags that loosen that
 * linter count (`swiftlint --quiet` only hides progress output, so it is not
 * one; `oxlint --quiet` hides warnings, so it is).
 */

import ts from "typescript";
import { field, fields, plain, type Collector } from "./tool-collector.ts";

type FlagRule = (flag: string) => boolean;

const startsWithAny =
  (...prefixes: string[]): FlagRule =>
  (flag) =>
    prefixes.some((prefix) => flag.startsWith(prefix));

function positiveLimit(flag: string): boolean {
  const value = /^--max-warnings=(?<n>-?\d+)$/u.exec(flag)?.groups?.["n"];
  return value !== undefined && Number(value) !== 0;
}

const OXLINT: FlagRule = (flag) =>
  flag === "--quiet" ||
  flag === "--no-astro-check" ||
  flag === "--no-error-on-unmatched-pattern" ||
  positiveLimit(flag) ||
  startsWithAny(
    "--disable-",
    "--ignore-pattern",
    "--ignore-path",
    "-A",
    "--allow",
  )(flag);

/** Linters and the flags that loosen each. */
const LINTERS: ReadonlyMap<string, FlagRule> = new Map([
  ["oxlint", OXLINT],
  ["oxlint-run", OXLINT],
  [
    "shellcheck",
    (flag) =>
      (flag.startsWith("--severity=") && flag !== "--severity=style") ||
      flag === "-S" ||
      startsWithAny("--exclude", "-e")(flag),
  ],
  ["clippy", startsWithAny("-A", "--allow", "--cap-lints")],
  ["cargo-clippy", startsWithAny("-A", "--allow", "--cap-lints")],
  [
    "ruff",
    (flag) =>
      flag === "--exit-zero" ||
      startsWithAny(
        "--ignore",
        "--extend-ignore",
        "--exclude",
        "--extend-exclude",
      )(flag),
  ],
  [
    "golangci-lint",
    (flag) =>
      flag === "--issues-exit-code=0" ||
      startsWithAny("--disable", "--exclude", "--new")(flag),
  ],
  ["swiftlint", (flag) => flag === "--lenient" || flag === "--no-strict"],
  [
    "hadolint",
    (flag) =>
      flag === "--no-fail" ||
      startsWithAny("--ignore", "--failure-threshold")(flag),
  ],
  [
    "knip",
    // Every `--no-*` switch but the progress bar drops a check or its exit
    // code (config hints, the exit code, gitignore).
    (flag) =>
      (flag.startsWith("--no-") && flag !== "--no-progress") ||
      startsWithAny("--exclude", "--max-issues")(flag),
  ],
  ["markdownlint-cli2", (flag) => flag === "--no-globs"],
]);

/** `node ./dist/oxlint-run.js` -> `oxlint-run`; `ruff@0.17.6` -> `ruff`. */
function commandName(word: string): string {
  const base = word.split("/").at(-1) ?? word;
  return base.replace(/@.*$/u, "").replace(/\.(?:[cm]?js|ts)$/u, "");
}

/** The loosening flags in one shell segment, as `<linter> <flag>`. */
export function segmentFlags(words: readonly string[]): string[] {
  const index = words.findIndex((word) => LINTERS.has(commandName(word)));
  if (index === -1) return [];
  const linter = commandName(words[index] ?? "");
  const loosens = LINTERS.get(linter) ?? (() => false);
  return words
    .slice(index + 1)
    .filter((word) => loosens(word))
    .map((flag) => `${linter} ${flag}`);
}

const SEPARATOR = /&&|\|\||[;|\n]|\bthen\b|\bdo\b/u;

/** Every loosening flag in a shell command, plus a swallowed exit status. */
export function commandFlags(command: string): string[] {
  const swallow = /\|\|\s*(?:true|:)(?:\s|$|;)/u.test(command)
    ? ["swallows-failure"]
    : [];
  return [
    ...command.split(SEPARATOR).flatMap((segment) =>
      segmentFlags(
        segment
          .trim()
          .split(/\s+/u)
          .map((word) => unquote(word)),
      ),
    ),
    ...swallow,
  ];
}

function unquote(word: string): string {
  return word.replaceAll(/^['"]|['"]$/gu, "");
}

const LINT_SCRIPT = /^(?:lint|check|format|typecheck)(?::|$)/u;

/** package.json: loosening flags in `lint`, `check*`, `format*` scripts. */
export const lintScripts: Collector = {
  family: "lint-script flags",
  pathspecs: ["*package.json"],
  file: /(?:^|\/)package\.json$/u,
  entries: (_path, text) =>
    plain(
      fields(field(JSON.parse(text), "scripts"))
        .filter(([name]) => LINT_SCRIPT.test(name))
        .flatMap(([name, command]) =>
          commandFlags(String(command)).map((flag) => `flag ${name} ${flag}`),
        ),
    ),
};

function sourceOf(path: string, text: string): ts.SourceFile {
  return ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
}

function visit(node: ts.Node, fn: (node: ts.Node) => void): void {
  fn(node);
  ts.forEachChild(node, (child) => {
    visit(child, fn);
  });
}

/** A string element's text; a template's literal head (`ruff@${v}` -> `ruff@`). */
function literalText(node: ts.Node): string | undefined {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  return ts.isTemplateExpression(node) ? node.head.text : undefined;
}

/** `scripts/tools` wrappers: loosening flags in their argv array literals. */
export const toolWrappers: Collector = {
  family: "lint-script flags",
  pathspecs: ["scripts/tools/*.ts"],
  file: /^scripts\/tools\/[^/]+(?<!\.test)\.ts$/u,
  entries: (path, text) => {
    const flags: string[] = [];
    visit(sourceOf(path, text), (node) => {
      if (!ts.isArrayLiteralExpression(node)) return;
      const words = node.elements.map((element) => literalText(element) ?? "");
      flags.push(...segmentFlags(words).map((flag) => `flag ${flag}`));
    });
    return plain(flags);
  },
};

/**
 * The compliance check's exemptions: `<workspace>:<script>` pairs allowed to
 * lack a required script, read from the `complianceExemptions` literal.
 */
export const complianceExemptions: Collector = {
  family: "compliance",
  pathspecs: ["scripts/checks/compliance-required-scripts.ts"],
  file: /^scripts\/checks\/compliance-required-scripts\.ts$/u,
  entries: (path, text) => {
    let literal: string | undefined;
    visit(sourceOf(path, text), (node) => {
      if (
        ts.isVariableDeclaration(node) &&
        node.name.getText() === "complianceExemptions" &&
        node.initializer !== undefined
      ) {
        visit(node.initializer, (inner) => {
          if (ts.isNoSubstitutionTemplateLiteral(inner)) literal ??= inner.text;
        });
      }
    });
    if (literal === undefined) {
      throw new Error(
        `${path}: no complianceExemptions template literal; teach scripts/checks/config-suppressions/script-tools.ts its new shape`,
      );
    }
    return plain(
      literal
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line !== "")
        .map((key) => `exempt ${key}`),
    );
  },
};
