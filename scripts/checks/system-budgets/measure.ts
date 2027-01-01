/** Measures the eight budget numbers of one workspace. */

import { stat } from "node:fs/promises";
import path from "node:path";
import { sourceRootsOf } from "@shepherdjerred/architecture/definition";
import { loadArchitectureDefinition } from "@shepherdjerred/architecture/load-config";
import { cruiseModuleGraph } from "@shepherdjerred/architecture/measure";
import ts from "typescript";
import { z } from "zod";
import {
  budgetOf,
  isCountedPath,
  SCRIPT_TEST_FILE,
} from "../check-directory-file-counts.ts";
import { round } from "./evaluate.ts";
import type { BudgetNumbers } from "./schema.ts";

const SCRIPT_FILE = /\.[cm]?[jt]sx?$/u;
const DECLARATION_FILE = /\.d\.[cm]?ts$/u;
export const NON_TS_SUFFIX = ":non-ts";
const NON_TS_SOURCE_FILE = /\.(?:rs|go|swift|cs|java|php|py)$/u;
const NON_TS_EXCLUDED_DIR =
  /(?:^|\/)(?:generated|target|build|\.build|vendor|bin|obj|dist|node_modules|tests?|__tests__|uitests?|fixtures?|testdata|stubs)\//iu;
const NON_TS_EXTRA_TEST_FILE = /(?:Tests?\.java|Test\.php)$/u;
/** `fooV2`, `parseV12Row`: a second version kept beside the first. */
const VERSIONED_IDENTIFIER = /[a-z]V[1-9]\d?(?![a-z0-9])/u;

const specs = z.record(z.string(), z.string()).default({});
const ManifestSchema = z.object({
  exports: z.union([z.string(), z.record(z.string(), z.unknown())]).optional(),
  dependencies: specs,
  devDependencies: specs,
  peerDependencies: specs,
  optionalDependencies: specs,
});

function entryPoints(manifest: z.output<typeof ManifestSchema>): number {
  if (manifest.exports === undefined) return 0;
  return typeof manifest.exports === "string"
    ? 1
    : Object.keys(manifest.exports).length;
}

function workspaceDependencies(
  manifest: z.output<typeof ManifestSchema>,
): number {
  const names = [
    manifest.dependencies,
    manifest.devDependencies,
    manifest.peerDependencies,
    manifest.optionalDependencies,
  ].flatMap((dependencies) =>
    Object.entries(dependencies)
      .filter(([, spec]) => spec.startsWith("workspace:"))
      .map(([name]) => name),
  );
  return new Set(names).size;
}

/** The deepest workspace holding a path, so nested workspaces count once. */
export function workspaceOf(
  file: string,
  workspaces: readonly string[],
): string | undefined {
  return workspaces
    .filter((workspace) => file.startsWith(`${workspace}/`))
    .toSorted((left, right) => right.length - left.length)[0];
}

function countLines(text: string): number {
  const newlines = text.split("\n").length - 1;
  return newlines + (text !== "" && !text.endsWith("\n") ? 1 : 0);
}

/** Top-level names a statement exports; `export *` counts as one. */
function exportsOf(statement: ts.Statement): number {
  if (ts.isExportAssignment(statement)) return 1;
  if (ts.isExportDeclaration(statement)) {
    const clause = statement.exportClause;
    return clause !== undefined && ts.isNamedExports(clause)
      ? clause.elements.length
      : 1;
  }
  const exported =
    ts.canHaveModifiers(statement) &&
    (ts.getModifiers(statement) ?? []).some(
      ({ kind }) => kind === ts.SyntaxKind.ExportKeyword,
    );
  if (!exported) return 0;
  return ts.isVariableStatement(statement)
    ? statement.declarationList.declarations.length
    : 1;
}

function collectVersioned(node: ts.Node, found: Set<string>): void {
  if (ts.isIdentifier(node) && VERSIONED_IDENTIFIER.test(node.text))
    found.add(node.text);
  ts.forEachChild(node, (child) => {
    collectVersioned(child, found);
  });
}

/** Ordered pairs of different modules with a path from the first to the second. */
export function transitivePairs(
  modules: readonly string[],
  edges: readonly (readonly [string, string])[],
): number {
  const imports = new Map(modules.map((module) => [module, new Set<string>()]));
  for (const [importer, imported] of edges)
    imports.get(importer)?.add(imported);
  let pairs = 0;
  for (const start of modules) {
    const reached = new Set([start]);
    // A Set visits entries added while it is iterated.
    for (const module of reached)
      for (const next of imports.get(module) ?? []) reached.add(next);
    pairs += reached.size - 1;
  }
  return pairs;
}

async function isDirectory(directory: string): Promise<boolean> {
  const info = await stat(directory).catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  });
  return info?.isDirectory() ?? false;
}

export type WorkspaceInput = {
  /** A real path: dependency-cruiser matches nothing under a symlinked one. */
  readonly repoRoot: string;
  readonly workspace: string;
  readonly workspaces: readonly string[];
  /** Repository-relative tracked files. */
  readonly tracked: ReadonlySet<string>;
};

function isCountedNonTsPath(
  file: string,
  workspace: string,
  workspaces: readonly string[],
  tracked: ReadonlySet<string>,
): boolean {
  if (!tracked.has(file) || !NON_TS_SOURCE_FILE.test(file)) return false;
  if (file.startsWith("sandbox/") || file.split("/").includes("generated"))
    return false;
  if (workspaceOf(file, workspaces) !== workspace) return false;
  const relative = file.slice(workspace.length + 1);
  if (NON_TS_EXCLUDED_DIR.test(relative)) return false;
  return budgetOf(file) === "source" && !NON_TS_EXTRA_TEST_FILE.test(file);
}

/** Measures non-TS source lines and module count for one workspace, or undefined if none. */
export async function measureNonTsWorkspace({
  repoRoot,
  workspace,
  workspaces,
  tracked,
  includeManifest,
}: WorkspaceInput & {
  readonly includeManifest: boolean;
}): Promise<BudgetNumbers | undefined> {
  const files = [...tracked].filter((file) =>
    isCountedNonTsPath(file, workspace, workspaces, tracked),
  );
  if (files.length === 0) return undefined;
  let sourceLines = 0;
  for (const file of files) {
    sourceLines += countLines(await Bun.file(path.join(repoRoot, file)).text());
  }
  const manifestFile = Bun.file(path.join(repoRoot, workspace, "package.json"));
  const manifest =
    includeManifest && (await manifestFile.exists())
      ? ManifestSchema.parse(await manifestFile.json())
      : undefined;
  return {
    sourceLines,
    modules: files.length,
    transitivePairs: 0,
    edgesPerModule: 0,
    exports: 0,
    entryPoints: manifest === undefined ? 0 : entryPoints(manifest),
    versionedIds: 0,
    workspaceDeps: manifest === undefined ? 0 : workspaceDependencies(manifest),
  };
}

/** Measures TypeScript/JavaScript module graph metrics, or why none apply. */
export async function measureTsWorkspace({
  repoRoot,
  workspace,
  workspaces,
  tracked,
}: WorkspaceInput): Promise<BudgetNumbers | { readonly unmeasured: string }> {
  const packageRoot = path.join(repoRoot, workspace);
  const definition = await loadArchitectureDefinition(packageRoot);
  const tsConfig = definition.tsConfigFileName;
  const roots = sourceRootsOf(definition);
  const listed = roots.map((root) => `${root}/`).join(", ");
  const present = await Promise.all(
    roots.map(async (root) => isDirectory(path.join(packageRoot, root))),
  );
  if (!present.includes(true)) return { unmeasured: `no ${listed} directory` };
  if (!(await Bun.file(path.join(packageRoot, tsConfig)).exists()))
    return { unmeasured: `no ${tsConfig}` };

  const counted = (file: string): boolean =>
    tracked.has(file) &&
    SCRIPT_FILE.test(file) &&
    !DECLARATION_FILE.test(file) &&
    isCountedPath(file) &&
    budgetOf(file) === "source" &&
    workspaceOf(file, workspaces) === workspace;
  const prefixes = roots.map((root) => `${workspace}/${root}/`);
  const authored = [...tracked].some(
    (file) =>
      prefixes.some((prefix) => file.startsWith(prefix)) && counted(file),
  );
  if (!authored)
    return { unmeasured: `no TypeScript or JavaScript in ${listed}` };

  // Throws when only some of the source roots are missing or empty: a config
  // that names them is wrong, and the workspace's numbers would be too low.
  // Only edges whose endpoints both count enter the budget. Avoid extracting
  // imports from colocated tests, but keep the same final ownership filter.
  const graph = await cruiseModuleGraph({
    packageRoot,
    definition,
    testFileSuffix: SCRIPT_TEST_FILE.source,
  });
  const modules = graph.modules.filter((module) =>
    counted(`${workspace}/${module}`),
  );
  const kept = new Set(modules);
  const edges = graph.edges.filter(
    ([importer, imported]) => kept.has(importer) && kept.has(imported),
  );

  let sourceLines = 0;
  let exported = 0;
  const versioned = new Set<string>();
  for (const module of modules) {
    const text = await Bun.file(path.join(packageRoot, module)).text();
    sourceLines += countLines(text);
    const source = ts.createSourceFile(module, text, ts.ScriptTarget.Latest);
    for (const statement of source.statements) exported += exportsOf(statement);
    collectVersioned(source, versioned);
  }
  const manifest = ManifestSchema.parse(
    await Bun.file(path.join(packageRoot, "package.json")).json(),
  );
  return {
    sourceLines,
    modules: modules.length,
    transitivePairs: transitivePairs(modules, edges),
    edgesPerModule: round(edges.length / modules.length),
    exports: exported,
    entryPoints: entryPoints(manifest),
    versionedIds: versioned.size,
    workspaceDeps: workspaceDependencies(manifest),
  };
}

/** The numbers, or why version 1 of the budgets cannot measure a workspace. */
export async function measureWorkspace(
  input: WorkspaceInput,
): Promise<BudgetNumbers | { readonly unmeasured: string }> {
  const tsResult = await measureTsWorkspace(input);
  if (!("unmeasured" in tsResult)) return tsResult;
  const nonTs = await measureNonTsWorkspace({
    ...input,
    includeManifest: true,
  });
  return nonTs ?? tsResult;
}
