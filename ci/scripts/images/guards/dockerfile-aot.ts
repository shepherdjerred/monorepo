import path from "node:path";
import { aotTypeImports } from "../../../../scripts/checks/ci/aot-type-imports.ts";
import {
  stageBuildEntries,
  stageCopiedPaths,
  type DockerfileStage,
} from "./dockerfile-stage-entrypoints.ts";
import {
  resolveWorkspaceSpecifier,
  traceReachableWorkspaceImports,
  type WorkspaceGraph,
} from "./workspace-import-graph.ts";

async function missingTypes(
  entries: readonly string[],
  graph: WorkspaceGraph,
  copied: readonly string[],
): Promise<string[]> {
  // An isolated scan records precisely the runtime sources of this command.
  // Type targets need to exist, but their own imports do not extend that walk.
  const importCache = new Map<string, readonly string[]>();
  await traceReachableWorkspaceImports(entries, { ...graph, importCache });
  const missing = new Set<string>();
  for (const [file, runtime] of importCache) {
    if (!/\.[cm]?tsx?$/u.test(file)) continue;
    const specs = aotTypeImports(file, await Bun.file(file).text(), runtime);
    for (const spec of specs) {
      const resolved = await resolveWorkspaceSpecifier(spec, graph);
      if (resolved?.absPath === undefined) continue;
      const target = path
        .relative(graph.repoRoot, resolved.absPath)
        .replaceAll("\\", "/");
      if (
        copied.some(
          (p) => p === "." || target === p || target.startsWith(p + "/"),
        )
      )
        continue;
      const from = path.relative(graph.repoRoot, file).replaceAll("\\", "/");
      missing.add(
        `missing COPY for ${target} before Bun AOT, imported by ${from} via "${spec}"`,
      );
    }
  }
  return [...missing];
}

export async function checkAotCopies(
  dockerfile: string,
  stage: DockerfileStage,
  stages: ReadonlyMap<string, DockerfileStage>,
  graph: WorkspaceGraph,
): Promise<string[]> {
  const violations: string[] = [];
  for (const [index, line] of stage.lines.entries()) {
    if (!line.includes("--aot")) continue;
    const entries = await stageBuildEntries(
      { ...stage, lines: [line] },
      graph,
      "aot",
    );
    if (entries.length === 0) continue;
    const before = { ...stage, lines: stage.lines.slice(0, index) };
    const copied = stageCopiedPaths(before, stages, true);
    for (const message of await missingTypes(entries, graph, copied)) {
      violations.push(`${dockerfile} [stage ${stage.name}]: ${message}`);
    }
  }
  return violations;
}
