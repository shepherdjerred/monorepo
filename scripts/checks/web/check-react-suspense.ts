#!/usr/bin/env bun
/** Ratchet authored React Suspense, lazy components and suspense query hooks.
 * The baseline is an exact multiset by file, violation kind and local spelling.
 * Removing an occurrence requires reducing its baseline count in the same change.
 */
import ts from "typescript";
import { fileURLToPath } from "node:url";
import nodePath from "node:path";
import { createHash } from "node:crypto";
import { readdir } from "node:fs/promises";
import { z } from "zod";

export type Finding = {
  path: string;
  kind: string;
  spelling: string;
  fingerprint: string;
  line: number;
};
export type Baseline = Record<string, number>;
const BaselineSchema = z.record(z.string(), z.number().int().positive());
const queryHooks = new Set([
  "useSuspenseQuery",
  "useSuspenseQueries",
  "useSuspenseInfiniteQuery",
]);

type Bindings = {
  reactNamespaces: Set<string>;
  queryNamespaces: Set<string>;
  suspense: Set<string>;
  lazy: Set<string>;
  createElement: Set<string>;
  hooks: Set<string>;
};

function addNamedBinding(
  bindings: Bindings,
  react: boolean,
  element: ts.ImportSpecifier,
): void {
  if (element.isTypeOnly) return;
  const imported = (element.propertyName ?? element.name).text;
  const local = element.name.text;
  if (react && imported === "Suspense") bindings.suspense.add(local);
  if (react && imported === "lazy") bindings.lazy.add(local);
  if (react && imported === "createElement") bindings.createElement.add(local);
  if (!react && queryHooks.has(imported)) bindings.hooks.add(local);
}

function collectImport(statement: ts.Statement, bindings: Bindings): void {
  if (
    !ts.isImportDeclaration(statement) ||
    !ts.isStringLiteral(statement.moduleSpecifier)
  )
    return;
  const module = statement.moduleSpecifier.text;
  const react = module === "react";
  if (!react && module !== "@tanstack/react-query") return;
  const clause = statement.importClause;
  if (
    clause === undefined ||
    clause.phaseModifier === ts.SyntaxKind.TypeKeyword
  )
    return;
  if (react && clause.name !== undefined)
    bindings.reactNamespaces.add(clause.name.text);
  const named = clause.namedBindings;
  if (named === undefined) return;
  if (ts.isNamespaceImport(named)) {
    (react ? bindings.reactNamespaces : bindings.queryNamespaces).add(
      named.name.text,
    );
    return;
  }
  for (const element of named.elements)
    addNamedBinding(bindings, react, element);
}

function collectBindings(file: ts.SourceFile): Bindings {
  const bindings: Bindings = {
    reactNamespaces: new Set(),
    queryNamespaces: new Set(),
    suspense: new Set(),
    lazy: new Set(),
    createElement: new Set(),
    hooks: new Set(),
  };
  for (const statement of file.statements) collectImport(statement, bindings);
  return bindings;
}

function member(node: ts.Node, namespaces: Set<string>, name: string): boolean {
  return (
    ts.isPropertyAccessExpression(node) &&
    ts.isIdentifier(node.expression) &&
    namespaces.has(node.expression.text) &&
    node.name.text === name
  );
}
function matches(
  node: ts.Node,
  names: Set<string>,
  namespaces: Set<string>,
  name: string,
): boolean {
  return (
    (ts.isIdentifier(node) && names.has(node.text)) ||
    member(node, namespaces, name)
  );
}
function isSuspense(node: ts.Node, bindings: Bindings): boolean {
  return matches(node, bindings.suspense, bindings.reactNamespaces, "Suspense");
}

type Match = { kind: string; node: ts.Node; occurrence: ts.Node };
function classifyCall(node: ts.CallExpression, bindings: Bindings): Match[] {
  const found: Match[] = [];
  const fn = node.expression;
  if (matches(fn, bindings.lazy, bindings.reactNamespaces, "lazy"))
    found.push({ kind: "lazy", node: fn, occurrence: node });
  if (
    (ts.isIdentifier(fn) && bindings.hooks.has(fn.text)) ||
    [...queryHooks].some((name) => member(fn, bindings.queryNamespaces, name))
  )
    found.push({ kind: "query", node: fn, occurrence: node });
  const first = node.arguments[0];
  if (
    first !== undefined &&
    matches(
      fn,
      bindings.createElement,
      bindings.reactNamespaces,
      "createElement",
    ) &&
    isSuspense(first, bindings)
  )
    found.push({ kind: "suspense", node: first, occurrence: node });
  return found;
}
function classify(node: ts.Node, bindings: Bindings): Match[] {
  if (
    (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
    isSuspense(node.tagName, bindings)
  )
    return [{ kind: "suspense", node: node.tagName, occurrence: node }];
  return ts.isCallExpression(node) ? classifyCall(node, bindings) : [];
}

export function scanSource(path: string, source: string): Finding[] {
  const file = ts.createSourceFile(
    path,
    source,
    ts.ScriptTarget.Latest,
    true,
    /\.[jt]sx$/.test(path) ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const bindings = collectBindings(file);
  const findings: Finding[] = [];
  const add = (kind: string, node: ts.Node, occurrence: ts.Node): void => {
    const fingerprint = createHash("sha256")
      .update(occurrence.getText(file))
      .digest("hex");
    findings.push({
      path,
      kind,
      spelling: node.getText(file),
      fingerprint,
      line: file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1,
    });
  };
  function visit(node: ts.Node): void {
    for (const match of classify(node, bindings))
      add(match.kind, match.node, match.occurrence);
    ts.forEachChild(node, visit);
  }
  visit(file);
  return findings;
}

export function included(path: string): boolean {
  return (
    path.startsWith("packages/") &&
    /\.[cm]?[jt]sx?$/.test(path) &&
    !/(?:^|\/)(?:node_modules|dist|build|generated|vendor|examples?|fixtures?|__tests__|coverage)(?:\/|$)/.test(
      path,
    ) &&
    !/\.(?:test|spec|stories|story|d)\.[cm]?[jt]sx?$/.test(path)
  );
}
export const keyOf = (finding: Finding): string =>
  `${finding.path}:${finding.kind}:${finding.spelling}:${finding.fingerprint}`;
export function counts(findings: readonly Finding[]): Baseline {
  const result: Baseline = {};
  for (const finding of findings) {
    const key = keyOf(finding);
    result[key] = (result[key] ?? 0) + 1;
  }
  return result;
}
export function compare(actual: Baseline, baseline: Baseline): string[] {
  return [...new Set([...Object.keys(actual), ...Object.keys(baseline)])]
    .toSorted()
    .flatMap((key) => {
      const found = actual[key] ?? 0;
      const expected = baseline[key] ?? 0;
      return found === expected
        ? []
        : [
            `${key}: found ${String(found)}, baseline ${String(expected)}${found < expected ? " (prune baseline)" : " (new violation)"}`,
          ];
    });
}
/** Entries may be pruned but never added or increased after introduction. */
export function compareBaseline(current: Baseline, base: Baseline): string[] {
  return Object.keys(current)
    .toSorted()
    .flatMap((key) =>
      (current[key] ?? 0) > (base[key] ?? 0)
        ? [
            `${key}: baseline increased from ${String(base[key] ?? 0)} to ${String(current[key])}`,
          ]
        : [],
    );
}
export async function collect(root: string): Promise<Finding[]> {
  const result: Finding[] = [];
  const excluded = new Set([
    "node_modules",
    "dist",
    "build",
    "generated",
    "vendor",
    "example",
    "examples",
    "fixture",
    "fixtures",
    "__tests__",
    "coverage",
    ".git",
  ]);
  async function walk(directory: string): Promise<void> {
    for (const entry of await readdir(nodePath.resolve(root, directory), {
      withFileTypes: true,
    })) {
      const filePath = `${directory}/${entry.name}`;
      if (entry.isDirectory()) {
        if (!excluded.has(entry.name)) await walk(filePath);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!included(filePath)) continue;
      const source = await Bun.file(`${root}/${filePath}`).text();
      if (
        !source.includes("Suspense") &&
        !source.includes("lazy") &&
        !source.includes("react-query")
      )
        continue;
      result.push(...scanSource(filePath, source));
    }
  }
  await walk("packages");
  return result;
}
function baselineAtBase(root: string): Baseline | undefined {
  const requested = Bun.env["CI_CHANGED_BASE"]?.trim();
  const ref =
    requested === undefined || requested === "" ? "origin/main" : requested;
  const merge = Bun.spawnSync(["git", "merge-base", ref, "HEAD"], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (merge.exitCode !== 0 && (requested === undefined || requested === "")) {
    console.warn(
      "check-react-suspense: origin/main is unavailable; checking the current baseline only",
    );
    return undefined;
  }
  if (merge.exitCode !== 0)
    throw new Error(
      `Cannot resolve check baseline against ${ref}: ${merge.stderr.toString()}`,
    );
  const base = merge.stdout.toString().trim();
  const path = "scripts/checks/web/react-suspense-baseline.json";
  const exists = Bun.spawnSync(["git", "cat-file", "-e", `${base}:${path}`], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (exists.exitCode !== 0) return undefined; // First introduction of the check.
  const show = Bun.spawnSync(["git", "show", `${base}:${path}`], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });
  if (show.exitCode !== 0)
    throw new Error(
      `Cannot read check baseline at ${base}: ${show.stderr.toString()}`,
    );
  return BaselineSchema.parse(JSON.parse(show.stdout.toString()));
}
if (import.meta.main) {
  const root = fileURLToPath(new URL("../../..", import.meta.url));
  const baseline = BaselineSchema.parse(
    await Bun.file(
      nodePath.resolve(root, "scripts/checks/web/react-suspense-baseline.json"),
    ).json(),
  );
  const findings = await collect(root);
  const base = baselineAtBase(root);
  const errors = [
    ...compare(counts(findings), baseline),
    ...(base === undefined ? [] : compareBaseline(baseline, base)),
  ];
  for (const error of errors) console.error(error);
  if (errors.length > 0) process.exitCode = 1;
  else
    console.log(
      `check-react-suspense: OK (${String(findings.length)} existing occurrences)`,
    );
}
