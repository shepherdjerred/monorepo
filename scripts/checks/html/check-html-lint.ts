#!/usr/bin/env bun
/**
 * Validates HTML structure, Astro syntax, and HTML accessibility across every
 * tracked `.html` and `.astro` file outside `sandbox/` and verbatim archived
 * Riot patch notes.
 *
 * - `.html` files are validated with `html-validate` using the repository's
 *   standard `html-validate:recommended` + `html-validate:prettier` preset,
 *   plus a `javascript:` URL check on link/media/form attributes.
 * - `.astro` files are parsed with `@astrojs/compiler-rs` (rejecting syntax
 *   diagnostics) and checked for core HTML accessibility invariants (`<img alt>`,
 *   `<html lang>`, `<iframe/embed title>`, `<button type>`, no `javascript:`
 *   URLs, and no duplicate static `id` within the same rendered branch).
 *
 *   bun run check-html-lint
 */

import { parse as parseAstro } from "@astrojs/compiler-rs";
import { HtmlValidate } from "html-validate";
import { z } from "zod";

import {
  checkFileContents,
  checkRepositoryFiles,
  type FileCheckResult,
  REPO_ROOT,
} from "../lib/file-content-check.ts";
import { extensionOf } from "../../tools/quality-ratchet-files.ts";

export const HTML_EXTENSIONS: ReadonlySet<string> = new Set(["html", "astro"]);

const EXCLUDED_PREFIXES: readonly string[] = [
  "sandbox/",
  "packages/scout-for-lol/packages/data/patch-notes-archive/",
];

const URL_ATTRS: readonly string[] = ["href", "src", "action", "formaction"];

const REQUIRED_ASTRO_ATTRS: Readonly<
  Record<string, { readonly attr: string; readonly rule: string }>
> = {
  img: { attr: "alt", rule: "wcag/h37" },
  html: { attr: "lang", rule: "element-required-attributes" },
  iframe: { attr: "title", rule: "element-required-attributes" },
  embed: { attr: "title", rule: "element-required-attributes" },
  button: { attr: "type", rule: "no-implicit-button-type" },
};

const JAVASCRIPT_URL_PATTERN = /^\s*javascript:/iu;

const HTML_JS_URL_ATTR_PATTERN =
  /\b(href|src|action|formaction)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/giu;

const AstNodeSchema = z.record(z.string(), z.unknown());

const htmlValidator = new HtmlValidate({
  extends: ["html-validate:recommended", "html-validate:prettier"],
});

/** True when `filePath` is a tracked HTML or Astro file that must pass lint. */
export function isHtmlLintCandidate(filePath: string): boolean {
  if (EXCLUDED_PREFIXES.some((prefix) => filePath.startsWith(prefix))) {
    return false;
  }
  const extension = extensionOf(filePath);
  return extension !== undefined && HTML_EXTENSIONS.has(extension);
}

function lineNumberAt(content: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset && index < content.length; index += 1) {
    if (content.codePointAt(index) === 10) {
      line += 1;
    }
  }
  return line;
}

/** Strip `<script>`, `<style>`, and HTML comments while preserving newlines for line numbers. */
function maskNonMarkupRegions(content: string): string {
  return content.replaceAll(
    /<!--[\s\S]*?-->|<script\b[^>]*>[\s\S]*?<\/script>|<style\b[^>]*>[\s\S]*?<\/style>/giu,
    (match) => match.replaceAll(/[^\n]/gu, " "),
  );
}

function findJavascriptUrlInHtml(content: string): string | undefined {
  const masked = maskNonMarkupRegions(content);
  for (const match of masked.matchAll(HTML_JS_URL_ATTR_PATTERN)) {
    const attrName = (match[1] ?? "").toLowerCase();
    const attrValue = match[2] ?? match[3] ?? match[4] ?? "";
    if (JAVASCRIPT_URL_PATTERN.test(attrValue)) {
      const line = lineNumberAt(content, match.index);
      return `line ${line.toString()}: no-javascript-url: forbidden javascript: URL in "${attrName}"`;
    }
  }
  return undefined;
}

/** Return an error message when HTML `content` fails validation or a11y checks, else undefined. */
export async function validateHtmlContent(
  content: string,
  filename = "input.html",
): Promise<string | undefined> {
  const report = await htmlValidator.validateString(content, filename);
  for (const result of report.results) {
    const first = result.messages[0];
    if (first !== undefined) {
      return `line ${first.line.toString()}:${first.column.toString()}: ${first.ruleId}: ${first.message}`;
    }
  }
  return findJavascriptUrlInHtml(content);
}

function toAstNode(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const result = AstNodeSchema.safeParse(value);
  return result.success ? result.data : undefined;
}

function readStringField(
  node: Record<string, unknown>,
  field: string,
): string | undefined {
  const candidate = node[field];
  return typeof candidate === "string" ? candidate : undefined;
}

function extractExpressionString(
  expr: Record<string, unknown>,
  allowInterpolatedPrefix: boolean,
): string | undefined {
  if (expr["type"] === "Literal") {
    return readStringField(expr, "value");
  }
  if (expr["type"] === "TemplateLiteral" && Array.isArray(expr["quasis"])) {
    const expressions = Array.isArray(expr["expressions"])
      ? expr["expressions"]
      : [];
    if (!allowInterpolatedPrefix && expressions.length > 0) {
      return undefined;
    }
    const firstQuasi = toAstNode(expr["quasis"][0]);
    const quasiValue = toAstNode(firstQuasi?.["value"]);
    if (quasiValue !== undefined) {
      return (
        readStringField(quasiValue, "cooked") ??
        readStringField(quasiValue, "raw")
      );
    }
  }
  return undefined;
}

function staticAttributeString(
  attrValue: unknown,
  allowInterpolatedPrefix = false,
): string | undefined {
  const record = toAstNode(attrValue);
  if (record === undefined) return undefined;
  if (record["type"] === "Literal") {
    return readStringField(record, "value");
  }
  if (record["type"] === "JSXExpressionContainer") {
    const expr = toAstNode(record["expression"]);
    return expr === undefined
      ? undefined
      : extractExpressionString(expr, allowInterpolatedPrefix);
  }
  return undefined;
}

function collectAstroAttributes(rawAttrs: readonly unknown[]): {
  readonly attrs: Map<string, unknown>;
  readonly hasSpread: boolean;
} {
  const attrs = new Map<string, unknown>();
  let hasSpread = false;
  for (const item of rawAttrs) {
    const attr = toAstNode(item);
    if (attr === undefined) continue;
    if (attr["type"] === "JSXSpreadAttribute") {
      hasSpread = true;
      continue;
    }
    if (attr["type"] !== "JSXAttribute") continue;
    const nameRecord = toAstNode(attr["name"]);
    if (nameRecord?.["type"] !== "JSXIdentifier") continue;
    const attrName = readStringField(nameRecord, "name");
    if (attrName !== undefined) {
      attrs.set(attrName.toLowerCase(), attr["value"]);
    }
  }
  return { attrs, hasSpread };
}

function checkAstroUrlsAndId(
  tag: string,
  line: string,
  attrs: ReadonlyMap<string, unknown>,
  seenIds: Set<string>,
): string | undefined {
  for (const urlAttr of URL_ATTRS) {
    const urlValue = staticAttributeString(attrs.get(urlAttr), true);
    if (urlValue !== undefined && JAVASCRIPT_URL_PATTERN.test(urlValue)) {
      return `line ${line}: no-javascript-url: <${tag}> has forbidden javascript: URL in "${urlAttr}"`;
    }
  }
  const idValue = staticAttributeString(attrs.get("id"));
  if (idValue === undefined || idValue.length === 0) return undefined;
  if (seenIds.has(idValue)) {
    return `line ${line}: no-dup-id: duplicate static id "${idValue}"`;
  }
  seenIds.add(idValue);
  return undefined;
}

function inspectAstroOpeningElement(
  node: Record<string, unknown>,
  seenIds: Set<string>,
  content: string,
): string | undefined {
  const nameRecord = toAstNode(node["name"]);
  if (nameRecord?.["type"] !== "JSXIdentifier") return undefined;
  const tag = readStringField(nameRecord, "name");
  if (tag === undefined) return undefined;

  const rawAttrs = Array.isArray(node["attributes"]) ? node["attributes"] : [];
  const { attrs, hasSpread } = collectAstroAttributes(rawAttrs);
  const startOffset = typeof node["start"] === "number" ? node["start"] : 0;
  const line = lineNumberAt(content, startOffset).toString();

  const required = REQUIRED_ASTRO_ATTRS[tag];
  if (required !== undefined && !hasSpread && !attrs.has(required.attr)) {
    return `line ${line}: ${required.rule}: <${tag}> is missing required "${required.attr}" attribute`;
  }
  return checkAstroUrlsAndId(tag, line, attrs, seenIds);
}

function walkConditionalExpression(
  node: Record<string, unknown>,
  seenIds: Set<string>,
  content: string,
): string | undefined {
  const testProblem = walkAstroAst(node["test"], seenIds, content);
  if (testProblem !== undefined) return testProblem;

  const consequentIds = new Set(seenIds);
  const consequentProblem = walkAstroAst(
    node["consequent"],
    consequentIds,
    content,
  );
  if (consequentProblem !== undefined) return consequentProblem;

  const alternateIds = new Set(seenIds);
  const alternateProblem = walkAstroAst(
    node["alternate"],
    alternateIds,
    content,
  );
  if (alternateProblem !== undefined) return alternateProblem;

  for (const id of consequentIds) seenIds.add(id);
  for (const id of alternateIds) seenIds.add(id);
  return undefined;
}

function walkAstroList(
  items: readonly unknown[],
  seenIds: Set<string>,
  content: string,
): string | undefined {
  for (const item of items) {
    const problem = walkAstroAst(item, seenIds, content);
    if (problem !== undefined) return problem;
  }
  return undefined;
}

function walkAstroAst(
  node: unknown,
  seenIds: Set<string>,
  content: string,
): string | undefined {
  if (Array.isArray(node)) {
    return walkAstroList(node, seenIds, content);
  }
  const record = toAstNode(node);
  if (record === undefined) return undefined;

  if (record["type"] === "JSXOpeningElement") {
    const problem = inspectAstroOpeningElement(record, seenIds, content);
    if (problem !== undefined) return problem;
  }
  if (record["type"] === "ConditionalExpression") {
    return walkConditionalExpression(record, seenIds, content);
  }
  return walkAstroList(Object.values(record), seenIds, content);
}

/** Return an error message when Astro `content` fails syntax or a11y checks, else undefined. */
export function validateAstroContent(content: string): string | undefined {
  try {
    const parsed = parseAstro(content);
    const firstError = parsed.diagnostics.find(
      (diagnostic) => diagnostic.severity === "error",
    );
    if (firstError !== undefined) {
      return `astro-parse: ${firstError.text}`;
    }
    return walkAstroAst(parsed.ast["body"], new Set<string>(), content);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** Validate a `.html` or `.astro` file's contents. */
export async function validateMarkupContent(
  content: string,
  filePath: string,
): Promise<string | undefined> {
  const extension = extensionOf(filePath);
  if (extension === "astro") {
    return validateAstroContent(content);
  }
  return validateHtmlContent(content, filePath);
}

export async function checkHtmlFiles(
  files: readonly string[],
  rootDir = REPO_ROOT,
): Promise<FileCheckResult> {
  return checkFileContents(files, validateMarkupContent, rootDir);
}

export async function checkRepository(
  trackedFiles?: readonly string[],
  rootDir = REPO_ROOT,
): Promise<FileCheckResult> {
  return checkRepositoryFiles({
    name: "check-html-lint",
    label: "HTML/Astro",
    isCandidate: isHtmlLintCandidate,
    validate: validateMarkupContent,
    trackedFiles,
    rootDir,
  });
}

type CliIo = {
  readonly log: (line: string) => void;
  readonly error: (line: string) => void;
};

const DEFAULT_CLI_IO: CliIo = {
  log: console.log,
  error: console.error,
};

export async function runCli(
  cliFiles: readonly string[],
  rootDir = REPO_ROOT,
  io: CliIo = DEFAULT_CLI_IO,
): Promise<number> {
  const { checked, failures } =
    cliFiles.length > 0
      ? await checkHtmlFiles(cliFiles, rootDir)
      : await checkRepository(undefined, rootDir);
  if (failures.length > 0) {
    for (const failure of failures) {
      io.error(`FAIL ${failure}`);
    }
    io.error(
      `\ncheck-html-lint: FAIL (${failures.length.toString()} of ${checked.toString()} files)`,
    );
    return 1;
  }
  io.log(`check-html-lint: OK (${checked.toString()} files)`);
  return 0;
}

if (import.meta.main) {
  process.exit(await runCli(process.argv.slice(2)));
}
