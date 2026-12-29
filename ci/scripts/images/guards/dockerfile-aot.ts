import path from "node:path";
import { isRecord } from "../../../../packages/ops-model/src/images/image-selection-lockfile.ts";
import { aotTypeImports } from "../../../../scripts/checks/ci/aot-type-imports.ts";
import {
  commandBuildEntries,
  stageLineage,
  stageCopiedPaths,
} from "./dockerfile-stage-entrypoints.ts";
import { type DockerfileStage, stageCommands } from "./dockerfile-commands.ts";
import {
  workspaceExport,
  owningWorkspace,
  resolveFileCandidate,
  resolveWorkspaceSpecifier,
  scanFileImports,
  traceReachableWorkspaceImports,
  type WorkspaceGraph,
} from "./workspace-import-graph.ts";

// Runtime resolution prefers "bun". TypeScript may need a separate artifact,
// which is excluded by .dockerignore even on a developer machine with dist/.
function generatedDeclaration(specifier: string, graph: WorkspaceGraph) {
  const match = workspaceExport(specifier, graph);
  if (match === undefined) return;
  const { workspace, subpath } = match;
  const table = workspace.exportsField;
  if (!isRecord(table)) return;
  const target = table[subpath];
  if (!isRecord(target)) return;
  const types = target["types"];
  if (typeof types !== "string" || !/^\.\/dist\/.+\.d\.[cm]?ts$/u.test(types))
    return;
  return {
    dir: workspace.dir,
    file: path.posix.join(workspace.dir, types),
  };
}

function* missingDeclarations(
  imports: readonly string[],
  graph: WorkspaceGraph,
  built: ReadonlySet<string>,
  from: string,
) {
  for (const spec of imports) {
    if (spec.startsWith(".") || spec.startsWith("#")) continue;
    const target = generatedDeclaration(spec, graph);
    if (target !== undefined && !built.has(target.dir)) {
      yield `build ${target.dir} before Bun AOT for ${target.file}, imported by ${from} via "${spec}"`;
    }
  }
}

async function missingTypes(
  entries: readonly string[],
  graph: WorkspaceGraph,
  copied: readonly string[],
  built: ReadonlySet<string>,
): Promise<string[]> {
  // An isolated scan records precisely the runtime sources of this command.
  const importCache = new Map<string, readonly string[]>();
  await traceReachableWorkspaceImports(entries, { ...graph, importCache });
  const missing: string[] = [];
  const contracts = new Set<string>();
  function checkCopy(file: string, from: string, spec: string): boolean {
    const target = path.relative(graph.repoRoot, file).replaceAll("\\", "/");
    if (
      copied.some(
        (p) => p === "." || target === p || target.startsWith(p + "/"),
      )
    )
      return true;
    missing.push(
      `missing COPY for ${target} before Bun AOT, imported by ${from} via "${spec}"`,
    );
    return false;
  }
  const apps = new Set(entries.map((entry) => owningWorkspace(entry, graph)));
  for (const [file, runtime] of importCache) {
    if (!/\.[cm]?tsx?$/u.test(file)) continue;
    const specs = aotTypeImports(file, await Bun.file(file).text(), runtime);
    const from = path.relative(graph.repoRoot, file).replaceAll("\\", "/");
    // Only the app's own files need the declarations of direct imports.
    if (apps.has(owningWorkspace(file, graph))) {
      missing.push(
        ...missingDeclarations([...runtime, ...specs], graph, built, from),
      );
    }
    for (const spec of specs) {
      const resolved = await resolveWorkspaceSpecifier(spec, graph);
      if (resolved?.absPath === undefined) continue;
      if (checkCopy(resolved.absPath, from, spec))
        contracts.add(resolved.absPath);
    }
  }
  await checkContractImports(contracts, graph, checkCopy);
  return [...new Set(missing)];
}

// A contract can expose a router type from a sibling file. Check that
// one type-only hop without pulling server implementations into the image.
async function checkContractImports(
  contracts: ReadonlySet<string>,
  graph: WorkspaceGraph,
  checkCopy: (file: string, from: string, spec: string) => boolean,
): Promise<void> {
  for (const file of contracts) {
    if (!/\.[cm]?tsx?$/u.test(file)) continue;
    const runtime = await scanFileImports(file, graph.importCache);
    const from = path.relative(graph.repoRoot, file).replaceAll("\\", "/");
    for (const spec of aotTypeImports(
      file,
      await Bun.file(file).text(),
      runtime,
      "relative",
    )) {
      const local = await resolveFileCandidate(
        path.resolve(path.dirname(file), spec),
        graph.fileResolveCache,
      );
      if (local !== undefined) checkCopy(local, from, spec);
    }
  }
}

function* aotCommands(
  stage: DockerfileStage,
  stages: ReadonlyMap<string, DockerfileStage>,
) {
  if (!stage.lines.some((line) => line.includes("--aot"))) return;
  const built = new Set<string>();
  for (const { owner, index, dir, command } of stageCommands(
    stageLineage(stage, stages, true),
  )) {
    if (/^bun(?:\s+--no-install)?\s+run\s+build$/u.test(command))
      built.add(dir);
    if (owner === stage && /\bbun\s+build\b.*\s--aot(?:\s|$)/u.test(command))
      yield { index, command, dir, built };
  }
}

export async function checkAotCopies(
  dockerfile: string,
  stage: DockerfileStage,
  stages: ReadonlyMap<string, DockerfileStage>,
  graph: WorkspaceGraph,
): Promise<string[]> {
  const violations: string[] = [];
  for (const { index, command, dir, built } of aotCommands(stage, stages)) {
    const entries = await commandBuildEntries(command, dir, graph);
    if (entries.length === 0) continue;
    const before = { ...stage, lines: stage.lines.slice(0, index) };
    const copied = stageCopiedPaths(before, stages, true);
    for (const message of await missingTypes(entries, graph, copied, built)) {
      violations.push(`${dockerfile} [stage ${stage.name}]: ${message}`);
    }
  }
  return violations;
}
