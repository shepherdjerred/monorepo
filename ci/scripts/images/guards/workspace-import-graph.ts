import nodePath from "node:path";
import { isRecord } from "../../../../packages/ops-model/src/images/image-selection-lockfile.ts";

export type WorkspaceNode = {
  readonly name: string;
  readonly dir: string;
  readonly prodDependencies: readonly string[];
  readonly allWorkspaceDependencies: readonly string[];
  readonly exportsField: unknown;
  readonly importsField: unknown;
  readonly mainField: string | undefined;
  readonly scripts: Readonly<Record<string, string>>;
};

export type WorkspaceGraph = {
  readonly repoRoot: string;
  readonly byName: ReadonlyMap<string, WorkspaceNode>;
  readonly byDir: ReadonlyMap<string, WorkspaceNode>;
  readonly sortedNames: readonly string[];
  readonly importCache: Map<string, readonly string[]>;
  readonly fileResolveCache: Map<string, string | undefined>;
};

export type ReachableWorkspaceImport = {
  readonly workspace: WorkspaceNode;
  readonly fromFile: string;
  readonly specifier: string;
  readonly targetFile: string | undefined;
  readonly viaPackageSpecifier: boolean;
};

const FILE_EXTENSIONS = [
  "",
  ".ts",
  ".tsx",
  ".mts",
  ".js",
  ".jsx",
  ".mjs",
  ".json",
  ".css",
] as const;

const INDEX_FILES = ["index.ts", "index.tsx", "index.js", "index.jsx"] as const;
const SOURCE_LOADERS: Readonly<Record<string, "ts" | "tsx" | "js" | "jsx">> = {
  ".ts": "ts",
  ".mts": "ts",
  ".tsx": "tsx",
  ".js": "js",
  ".mjs": "js",
  ".jsx": "jsx",
};

const JSX_TSCONFIG = JSON.stringify({ compilerOptions: { jsx: "react" } });
const TRANSPILERS = {
  ts: new Bun.Transpiler({ loader: "ts" }),
  tsx: new Bun.Transpiler({ loader: "tsx", tsconfig: JSX_TSCONFIG }),
  js: new Bun.Transpiler({ loader: "js" }),
  jsx: new Bun.Transpiler({ loader: "jsx", tsconfig: JSX_TSCONFIG }),
} as const;

async function readJsonObject(
  filePath: string,
): Promise<Record<string, unknown>> {
  const parsed: unknown = await Bun.file(filePath).json();
  if (!isRecord(parsed)) {
    throw new TypeError(`${filePath} must contain a JSON object`);
  }
  return parsed;
}

function extractWorkspaceDeps(
  manifest: Record<string, unknown>,
  fields: readonly string[],
): string[] {
  const deps = new Set<string>();
  for (const field of fields) {
    const raw = manifest[field];
    if (!isRecord(raw)) continue;
    for (const [name, version] of Object.entries(raw)) {
      if (typeof version === "string" && version.startsWith("workspace:")) {
        deps.add(name);
      }
    }
  }
  return [...deps];
}

function extractScripts(
  manifest: Record<string, unknown>,
): Record<string, string> {
  const raw = manifest["scripts"];
  if (!isRecord(raw)) return {};
  const scripts: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value === "string") scripts[key] = value;
  }
  return scripts;
}

export async function loadWorkspaceGraph(
  repoRoot: string,
): Promise<WorkspaceGraph> {
  const rootManifest = await readJsonObject(
    nodePath.join(repoRoot, "package.json"),
  );
  const workspaces = rootManifest["workspaces"];
  if (
    !Array.isArray(workspaces) ||
    !workspaces.every((entry) => typeof entry === "string")
  ) {
    throw new TypeError("root package.json must declare a string[] workspaces");
  }
  const nodes = await Promise.all(
    workspaces.map(async (dir) => {
      const manifest = await readJsonObject(
        nodePath.join(repoRoot, dir, "package.json"),
      );
      const name = manifest["name"];
      if (typeof name !== "string") {
        throw new TypeError(`${dir}/package.json must declare a string name`);
      }
      const node: WorkspaceNode = {
        name,
        dir: dir.replace(/\/$/, ""),
        prodDependencies: extractWorkspaceDeps(manifest, ["dependencies"]),
        allWorkspaceDependencies: extractWorkspaceDeps(manifest, [
          "dependencies",
          "devDependencies",
          "optionalDependencies",
          "peerDependencies",
        ]),
        exportsField: manifest["exports"],
        importsField: manifest["imports"],
        mainField:
          typeof manifest["main"] === "string" ? manifest["main"] : undefined,
        scripts: extractScripts(manifest),
      };
      return node;
    }),
  );
  const byName = new Map(nodes.map((node) => [node.name, node]));
  const byDir = new Map(nodes.map((node) => [node.dir, node]));
  const sortedNames = [...byName.keys()].sort((a, b) => b.length - a.length);
  return {
    repoRoot,
    byName,
    byDir,
    sortedNames,
    importCache: new Map(),
    fileResolveCache: new Map(),
  };
}

export function workspaceDependencyClosure(
  filters: readonly string[],
  graph: WorkspaceGraph,
  mode: "prod" | "build",
): Set<string> {
  const closure = new Set<string>();
  const pending: string[] = [];
  for (const filter of filters) {
    const glob = new Bun.Glob(filter);
    const matches = [...graph.byName.keys()].filter((name) => glob.match(name));
    if (matches.length === 0) {
      throw new Error(`install filter matches no workspace: ${filter}`);
    }
    pending.push(...matches);
  }
  while (pending.length > 0) {
    const name = pending.pop();
    if (name === undefined || closure.has(name)) continue;
    const node = graph.byName.get(name);
    if (node === undefined) continue;
    closure.add(name);
    const deps =
      mode === "prod" ? node.prodDependencies : node.allWorkspaceDependencies;
    pending.push(...deps);
  }
  return closure;
}

async function findFileCandidate(
  basePath: string,
): Promise<string | undefined> {
  for (const ext of FILE_EXTENSIONS) {
    const candidate = `${basePath}${ext}`;
    if (await Bun.file(candidate).exists()) return candidate;
  }
  if (basePath.endsWith(".js") || basePath.endsWith(".jsx")) {
    const stem = basePath.replace(/\.jsx?$/, "");
    for (const ext of [".ts", ".tsx"]) {
      const candidate = `${stem}${ext}`;
      if (await Bun.file(candidate).exists()) return candidate;
    }
  }
  for (const indexFile of INDEX_FILES) {
    const candidate = nodePath.join(basePath, indexFile);
    if (await Bun.file(candidate).exists()) return candidate;
  }
  return undefined;
}

export async function resolveFileCandidate(
  basePath: string,
  cache: Map<string, string | undefined>,
): Promise<string | undefined> {
  if (cache.has(basePath)) return cache.get(basePath);
  const found = await findFileCandidate(basePath);
  cache.set(basePath, found);
  return found;
}

function pickExportTarget(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (!isRecord(value)) return undefined;
  for (const condition of ["bun", "import", "default", "types"]) {
    const nested = pickExportTarget(value[condition]);
    if (nested !== undefined) return nested;
  }
  return undefined;
}

function matchSubpathPattern(
  table: Record<string, unknown>,
  subpath: string,
): string | undefined {
  if (subpath in table) return pickExportTarget(table[subpath]);
  for (const [pattern, raw] of Object.entries(table)) {
    const starIndex = pattern.indexOf("*");
    if (starIndex === -1) continue;
    const prefix = pattern.slice(0, starIndex);
    const suffix = pattern.slice(starIndex + 1);
    if (!subpath.startsWith(prefix) || !subpath.endsWith(suffix)) continue;
    const matched = subpath.slice(
      prefix.length,
      subpath.length - suffix.length,
    );
    const target = pickExportTarget(raw);
    if (target !== undefined) return target.replace("*", matched);
  }
  return undefined;
}

function resolveExportPath(
  node: WorkspaceNode,
  subpath: string,
): string | undefined {
  if (typeof node.exportsField === "string") {
    return subpath === "." ? node.exportsField : undefined;
  }
  return isRecord(node.exportsField)
    ? matchSubpathPattern(node.exportsField, subpath)
    : undefined;
}

async function resolveWorkspaceTarget(
  node: WorkspaceNode,
  relativeTarget: string,
  graph: WorkspaceGraph,
): Promise<string | undefined> {
  const primary = await resolveFileCandidate(
    nodePath.join(graph.repoRoot, node.dir, relativeTarget),
    graph.fileResolveCache,
  );
  if (primary !== undefined) return primary;
  if (
    relativeTarget.startsWith("./dist/") ||
    relativeTarget.startsWith("dist/")
  ) {
    const sourceTarget = relativeTarget.replace(/^(?:\.\/)?dist\//, "src/");
    return resolveFileCandidate(
      nodePath.join(graph.repoRoot, node.dir, sourceTarget),
      graph.fileResolveCache,
    );
  }
  return undefined;
}

export async function resolveWorkspaceSpecifier(
  specifier: string,
  graph: WorkspaceGraph,
): Promise<
  | { readonly workspace: WorkspaceNode; readonly absPath: string | undefined }
  | undefined
> {
  const pkgName = graph.sortedNames.find(
    (name) => specifier === name || specifier.startsWith(`${name}/`),
  );
  if (pkgName === undefined) return undefined;
  const workspace = graph.byName.get(pkgName);
  if (workspace === undefined) return undefined;
  const subpath =
    specifier === pkgName ? "." : `./${specifier.slice(pkgName.length + 1)}`;
  const exportTarget = resolveExportPath(workspace, subpath);
  if (exportTarget !== undefined) {
    return {
      workspace,
      absPath: await resolveWorkspaceTarget(workspace, exportTarget, graph),
    };
  }
  const fallback =
    subpath === "." ? (workspace.mainField ?? "src/index.ts") : subpath;
  const absPath =
    (await resolveWorkspaceTarget(workspace, fallback, graph)) ??
    (subpath === "."
      ? undefined
      : await resolveWorkspaceTarget(
          workspace,
          `src/${subpath.slice(2)}`,
          graph,
        ));
  return { workspace, absPath };
}

export function owningWorkspace(
  absPath: string,
  graph: WorkspaceGraph,
): WorkspaceNode | undefined {
  const rel = nodePath.relative(graph.repoRoot, absPath).replaceAll("\\", "/");
  let best: WorkspaceNode | undefined;
  for (const [dir, node] of graph.byDir) {
    if (
      (rel === dir || rel.startsWith(`${dir}/`)) &&
      (best === undefined || dir.length > best.dir.length)
    ) {
      best = node;
    }
  }
  return best;
}

async function resolveHashImport(
  specifier: string,
  fromAbs: string,
  graph: WorkspaceGraph,
): Promise<string | undefined> {
  const owner = owningWorkspace(fromAbs, graph);
  if (owner === undefined || !isRecord(owner.importsField)) return undefined;
  const target = matchSubpathPattern(owner.importsField, specifier);
  return target === undefined
    ? undefined
    : resolveFileCandidate(
        nodePath.join(graph.repoRoot, owner.dir, target),
        graph.fileResolveCache,
      );
}

async function scanCssImports(absPath: string): Promise<string[]> {
  const content = await Bun.file(absPath).text();
  return [
    ...content.matchAll(/@import\s+(?:url\()?["']([^"']+)["']\)?/g),
  ].flatMap((match) => (match[1] === undefined ? [] : [match[1]]));
}

async function scanSourceImports(
  absPath: string,
  loader: "ts" | "tsx" | "js" | "jsx",
): Promise<string[]> {
  const raw = await Bun.file(absPath).text();
  const content = raw.startsWith("#!")
    ? raw.slice(Math.max(0, raw.indexOf("\n") + 1))
    : raw;
  return TRANSPILERS[loader].scanImports(content).map((entry) => entry.path);
}

async function scanFileImports(
  absPath: string,
  cache: Map<string, readonly string[]>,
): Promise<readonly string[]> {
  const cached = cache.get(absPath);
  if (cached !== undefined) return cached;
  const ext = nodePath.extname(absPath);
  const loader = SOURCE_LOADERS[ext];
  const specifiers =
    ext === ".css"
      ? await scanCssImports(absPath)
      : loader === undefined
        ? []
        : await scanSourceImports(absPath, loader);
  cache.set(absPath, specifiers);
  return specifiers;
}

function recordReachable(
  found: Map<string, ReachableWorkspaceImport>,
  edge: ReachableWorkspaceImport,
): void {
  const existing = found.get(edge.workspace.dir);
  if (
    existing === undefined ||
    (!existing.viaPackageSpecifier && edge.viaPackageSpecifier)
  ) {
    found.set(edge.workspace.dir, edge);
  }
}

async function followSpecifier(options: {
  readonly specifier: string;
  readonly currentFile: string;
  readonly fromRel: string;
  readonly fromOwner: WorkspaceNode | undefined;
  readonly graph: WorkspaceGraph;
  readonly found: Map<string, ReachableWorkspaceImport>;
  readonly queue: string[];
}): Promise<void> {
  const { specifier, currentFile, fromRel, fromOwner, graph, found, queue } =
    options;
  if (specifier.startsWith(".")) {
    const resolved = await resolveFileCandidate(
      nodePath.resolve(nodePath.dirname(currentFile), specifier),
      graph.fileResolveCache,
    );
    if (resolved === undefined) return;
    const targetOwner = owningWorkspace(resolved, graph);
    if (
      targetOwner !== undefined &&
      fromOwner !== undefined &&
      targetOwner.dir !== fromOwner.dir
    ) {
      recordReachable(found, {
        workspace: targetOwner,
        fromFile: fromRel,
        specifier,
        targetFile: nodePath
          .relative(graph.repoRoot, resolved)
          .replaceAll("\\", "/"),
        viaPackageSpecifier: false,
      });
    }
    queue.push(resolved);
    return;
  }
  if (specifier.startsWith("#")) {
    const resolved = await resolveHashImport(specifier, currentFile, graph);
    if (resolved !== undefined) queue.push(resolved);
    return;
  }
  const resolved = await resolveWorkspaceSpecifier(specifier, graph);
  if (resolved === undefined) return;
  recordReachable(found, {
    workspace: resolved.workspace,
    fromFile: fromRel,
    specifier,
    targetFile:
      resolved.absPath === undefined
        ? undefined
        : nodePath
            .relative(graph.repoRoot, resolved.absPath)
            .replaceAll("\\", "/"),
    viaPackageSpecifier: true,
  });
  if (resolved.absPath !== undefined) queue.push(resolved.absPath);
}

export async function traceReachableWorkspaceImports(
  entryFiles: readonly string[],
  graph: WorkspaceGraph,
): Promise<ReadonlyMap<string, ReachableWorkspaceImport>> {
  const visited = new Set<string>();
  const found = new Map<string, ReachableWorkspaceImport>();
  const queue = [...entryFiles];
  while (queue.length > 0) {
    const currentFile = queue.pop();
    if (currentFile === undefined || visited.has(currentFile)) continue;
    visited.add(currentFile);
    const fromOwner = owningWorkspace(currentFile, graph);
    const fromRel = nodePath
      .relative(graph.repoRoot, currentFile)
      .replaceAll("\\", "/");
    const specifiers = await scanFileImports(currentFile, graph.importCache);
    for (const specifier of specifiers) {
      await followSpecifier({
        specifier,
        currentFile,
        fromRel,
        fromOwner,
        graph,
        found,
        queue,
      });
    }
  }
  return found;
}
