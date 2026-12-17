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
const reactSuspendingApis = new Set(["Suspense", "lazy", "use"]);
const routerModules = new Set([
  "@tanstack/react-router",
  "react-router",
  "react-router-dom",
]);
const routerSuspendingApis = new Set([
  "Await",
  "useAwaited",
  "lazyRouteComponent",
  "createLazyFileRoute",
]);
const routerSuspenseOptions = new Set([
  "pendingComponent",
  "defaultPendingComponent",
  "wrapInSuspense",
]);

type Match = { kind: string; node: ts.Node; occurrence: ts.Node };
type RestrictedModule = ReadonlySet<string>;

function restrictedModule(module: string): RestrictedModule | undefined {
  if (module === "react") return reactSuspendingApis;
  if (module === "@tanstack/react-query") return queryHooks;
  return routerModules.has(module) ? routerSuspendingApis : undefined;
}

function namespaceBindings(file: ts.SourceFile): Map<string, RestrictedModule> {
  const namespaces = new Map<string, RestrictedModule>();
  for (const statement of file.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    )
      continue;
    const restricted = restrictedModule(statement.moduleSpecifier.text);
    const clause = statement.importClause;
    if (
      restricted === undefined ||
      clause === undefined ||
      clause.phaseModifier === ts.SyntaxKind.TypeKeyword
    )
      continue;
    if (clause.name !== undefined) namespaces.set(clause.name.text, restricted);
    const named = clause.namedBindings;
    if (named !== undefined && ts.isNamespaceImport(named)) {
      namespaces.set(named.name.text, restricted);
    }
  }
  return namespaces;
}

function restrictedNames(
  declaration: ts.ImportDeclaration | ts.ExportDeclaration,
  names: readonly (ts.ImportSpecifier | ts.ExportSpecifier)[],
  restricted: RestrictedModule,
  kind: "import" | "re-export",
): Match[] {
  return names.flatMap((element) => {
    const name = element.propertyName ?? element.name;
    return !element.isTypeOnly && restricted.has(name.text)
      ? [{ kind, node: name, occurrence: declaration }]
      : [];
  });
}

function importMatches(
  statement: ts.ImportDeclaration,
  restricted: RestrictedModule,
): Match[] {
  const clause = statement.importClause;
  if (
    clause === undefined ||
    clause.phaseModifier === ts.SyntaxKind.TypeKeyword
  )
    return [];
  const binding = clause.namedBindings;
  return binding !== undefined && ts.isNamedImports(binding)
    ? restrictedNames(statement, binding.elements, restricted, "import")
    : [];
}

function exportMatches(
  statement: ts.ExportDeclaration,
  specifier: ts.StringLiteral,
  restricted: RestrictedModule,
): Match[] {
  if (statement.isTypeOnly) return [];
  const clause = statement.exportClause;
  return clause !== undefined && ts.isNamedExports(clause)
    ? restrictedNames(statement, clause.elements, restricted, "re-export")
    : [{ kind: "re-export", node: specifier, occurrence: statement }];
}

function restrictedImports(file: ts.SourceFile): Match[] {
  return file.statements.flatMap((statement) => {
    if (
      !ts.isImportDeclaration(statement) &&
      !ts.isExportDeclaration(statement)
    )
      return [];
    const { moduleSpecifier } = statement;
    if (moduleSpecifier === undefined || !ts.isStringLiteral(moduleSpecifier))
      return [];
    const restricted = restrictedModule(moduleSpecifier.text);
    if (restricted === undefined) return [];
    return ts.isImportDeclaration(statement)
      ? importMatches(statement, restricted)
      : exportMatches(statement, moduleSpecifier, restricted);
  });
}

function propertyOf(
  node: ts.Node,
): { owner: ts.Expression; property: string } | undefined {
  if (ts.isPropertyAccessExpression(node))
    return { owner: node.expression, property: node.name.text };
  if (
    ts.isElementAccessExpression(node) &&
    ts.isStringLiteral(node.argumentExpression)
  ) {
    return { owner: node.expression, property: node.argumentExpression.text };
  }
  return undefined;
}

function isRestrictedAccess(
  node: ts.Node,
  namespaces: Map<string, RestrictedModule>,
): boolean {
  const access = propertyOf(node);
  return (
    access !== undefined &&
    namespaceOf(access.owner, namespaces)?.has(access.property) === true
  );
}

function namespaceOf(
  expression: ts.Expression,
  namespaces: Map<string, RestrictedModule>,
): RestrictedModule | undefined {
  if (ts.isIdentifier(expression)) return namespaces.get(expression.text);
  if (
    ts.isParenthesizedExpression(expression) ||
    ts.isAwaitExpression(expression)
  ) {
    return namespaceOf(expression.expression, namespaces);
  }
  if (!ts.isCallExpression(expression)) return undefined;
  const name = expression.arguments[0];
  if (name === undefined || !ts.isStringLiteral(name)) return undefined;
  const callee = expression.expression;
  return callee.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(callee) && callee.text === "require")
    ? restrictedModule(name.text)
    : undefined;
}

function isSuspenseRouterOption(node: ts.Node): boolean {
  return (
    ts.isPropertyAssignment(node) &&
    (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name)) &&
    routerSuspenseOptions.has(node.name.text) &&
    node.initializer.kind !== ts.SyntaxKind.FalseKeyword &&
    node.initializer.kind !== ts.SyntaxKind.NullKeyword &&
    !(
      ts.isIdentifier(node.initializer) && node.initializer.text === "undefined"
    )
  );
}

function embeddedSource(path: string, source: string): string {
  if (path.endsWith(".astro")) {
    return [
      /^---\r?\n([\s\S]*?)^---[ \t]*$/m.exec(source)?.[1] ?? "",
      ...Array.from(
        source.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi),
        (match) => match[1],
      ),
      ...templateMembers(source),
    ].join("\n");
  }
  if (path.endsWith(".mdx")) {
    const withoutExamples = withoutFences(source);
    const declarations = withoutExamples.matchAll(
      /^(?:import|export)\s[^;]*?\bfrom\s+["'][^"'\n]+["'];?/gm,
    );
    return [
      ...Array.from(declarations, (match) => match[0]),
      ...templateMembers(withoutExamples),
    ].join("\n");
  }
  return source;
}

function withoutFences(source: string): string {
  let fence: string | undefined;
  return source
    .split("\n")
    .filter((line) => {
      const match = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (fence === undefined) {
        fence = match;
        return match === undefined;
      }
      if (match?.startsWith(fence) === true && line.trim() === match)
        fence = undefined;
      return false;
    })
    .join("\n");
}

function templateMembers(source: string): string[] {
  return Array.from(
    source.matchAll(/<([a-z_$][\w$]*\.[a-z_$][\w$]*)\b/gi),
    (match) => `${match[1] ?? ""};`,
  );
}

function bindNamespace(
  node: ts.VariableDeclaration,
  namespaces: Map<string, RestrictedModule>,
): Match[] {
  if (node.initializer === undefined) return [];
  const module = namespaceOf(node.initializer, namespaces);
  if (module === undefined) return [];
  if (ts.isIdentifier(node.name)) namespaces.set(node.name.text, module);
  if (!ts.isObjectBindingPattern(node.name)) return [];
  return node.name.elements.flatMap(({ propertyName, name }) => {
    const key = propertyName ?? name;
    return (ts.isIdentifier(key) || ts.isStringLiteral(key)) &&
      module.has(key.text)
      ? [{ kind: "namespace", node: key, occurrence: node }]
      : [];
  });
}

export function scanSource(path: string, source: string): Finding[] {
  const file = ts.createSourceFile(
    path,
    embeddedSource(path, source),
    ts.ScriptTarget.Latest,
    true,
    /\.[jt]sx$/.test(path) ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const namespaces = namespaceBindings(file);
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
  for (const match of restrictedImports(file))
    add(match.kind, match.node, match.occurrence);
  function visit(node: ts.Node): void {
    if (ts.isVariableDeclaration(node)) {
      for (const match of bindNamespace(node, namespaces))
        add(match.kind, match.node, match.occurrence);
    }
    if (isRestrictedAccess(node, namespaces)) add("namespace", node, node);
    if (isSuspenseRouterOption(node)) add("router", node, node);
    ts.forEachChild(node, visit);
  }
  visit(file);
  return findings;
}

export function included(path: string): boolean {
  return (
    path.startsWith("packages/") &&
    /\.(?:[cm]?[jt]sx?|astro|mdx)$/.test(path) &&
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
        !source.includes("react-query") &&
        !source.includes('"react"') &&
        !source.includes("'react'") &&
        !source.includes("react-router") &&
        !source.includes("pendingComponent") &&
        !source.includes("defaultPendingComponent") &&
        !source.includes("wrapInSuspense")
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
    windowsHide: true,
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
    windowsHide: true,
  });
  if (exists.exitCode !== 0) return undefined; // First introduction of the check.
  const show = Bun.spawnSync(["git", "show", `${base}:${path}`], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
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
