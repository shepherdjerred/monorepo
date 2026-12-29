import {
  buildInstall,
  parseStageInstallFilters,
} from "./dockerfile-installs.ts";
import nodePath from "node:path";
import { checkAotCopies } from "./dockerfile-aot.ts";
import { isRecord } from "../../../../packages/ops-model/src/images/image-selection-lockfile.ts";
import {
  CATALOG_CORE,
  firstPartyOwner,
  type CatalogCore,
} from "../../../../packages/ops-model/src/delivery-catalog/core.ts";
import { publicationOwners } from "../../../../packages/ops-model/src/delivery-catalog/publication-owners.ts";
import {
  SERVICE_CATALOG,
  ServiceIndex,
  type Catalog,
} from "../../../../packages/ops-model/src/catalog.ts";
import { imageIdentity } from "../../../../scripts/lib/image-pin-catalog.ts";
import {
  parseDockerfileStages,
  parseWorkspaceManifestFilters,
  prismaWorkspaces,
  resolveRuntimeEntrypoint,
  stageBuildEntries,
  stageCopiedPaths,
  stageLineage,
} from "./dockerfile-stage-entrypoints.ts";
import type { DockerfileStage } from "./dockerfile-commands.ts";
import {
  owningWorkspace,
  traceReachableWorkspaceImports,
  workspaceDependencyClosure,
  type ReachableWorkspaceImport,
  type WorkspaceGraph,
} from "./workspace-import-graph.ts";

export type StageCheckSummary = {
  readonly stage: string;
  readonly entryCount: number;
  readonly reachableWorkspaces: readonly string[];
};

export type DockerfileClosureReport = {
  readonly dockerfilePath: string;
  readonly usesWorkspaceManifests: boolean;
  readonly manifestFilters: readonly string[];
  readonly buildChecks: readonly StageCheckSummary[];
  readonly runtimeCheck: StageCheckSummary | undefined;
  readonly violations: readonly string[];
};

function isPathCovered(
  targetFile: string | undefined,
  workspaceDir: string,
  copiedPaths: readonly string[],
): boolean {
  for (const copied of copiedPaths) {
    if (copied === ".") return true;
    if (
      targetFile !== undefined &&
      (targetFile === copied || targetFile.startsWith(`${copied}/`))
    ) {
      return true;
    }
    if (workspaceDir === copied || workspaceDir.startsWith(`${copied}/`)) {
      return true;
    }
  }
  return false;
}

function collectEdgeViolations(options: {
  readonly dockerfilePath: string;
  readonly stageName: string;
  readonly edge: ReachableWorkspaceImport;
  readonly copied: readonly string[];
  readonly allowedClosure: ReadonlySet<string> | undefined;
  readonly closureLabel: string;
  readonly violations: string[];
}): void {
  const {
    dockerfilePath,
    stageName,
    edge,
    copied,
    allowedClosure,
    closureLabel,
    violations,
  } = options;
  if (!isPathCovered(edge.targetFile, edge.workspace.dir, copied)) {
    violations.push(
      `${dockerfilePath} [stage ${stageName}]: missing COPY for ${edge.workspace.name} (${edge.workspace.dir}) imported by ${edge.fromFile} via "${edge.specifier}"`,
    );
  }
  if (
    allowedClosure !== undefined &&
    edge.viaPackageSpecifier &&
    !allowedClosure.has(edge.workspace.name)
  ) {
    violations.push(
      `${dockerfilePath} [stage ${stageName}]: ${edge.workspace.name} (${edge.workspace.dir}) imported by ${edge.fromFile} via "${edge.specifier}" is missing from ${closureLabel} workspace closure`,
    );
  }
}

async function checkStageReachability(options: {
  readonly dockerfilePath: string;
  readonly stage: DockerfileStage;
  readonly stagesByName: ReadonlyMap<string, DockerfileStage>;
  readonly entryFiles: readonly string[];
  readonly allowedClosure: ReadonlySet<string> | undefined;
  readonly closureLabel: string;
  readonly graph: WorkspaceGraph;
}): Promise<{
  readonly summary: StageCheckSummary;
  readonly violations: string[];
}> {
  const {
    dockerfilePath,
    stage,
    stagesByName,
    entryFiles,
    allowedClosure,
    closureLabel,
    graph,
  } = options;
  const copied = stageCopiedPaths(stage, stagesByName, true);
  const reachable = await traceReachableWorkspaceImports(entryFiles, graph);
  const violations: string[] = [];

  for (const entry of entryFiles) {
    const owner = owningWorkspace(entry, graph);
    if (owner === undefined) continue;
    const entryRel = nodePath
      .relative(graph.repoRoot, entry)
      .replaceAll("\\", "/");
    if (!isPathCovered(entryRel, owner.dir, copied)) {
      violations.push(
        `${dockerfilePath} [stage ${stage.name}]: missing COPY for entrypoint workspace ${owner.name} (${owner.dir}) needed by ${entryRel}`,
      );
    }
  }
  for (const edge of reachable.values()) {
    collectEdgeViolations({
      dockerfilePath,
      stageName: stage.name,
      edge,
      copied,
      allowedClosure,
      closureLabel,
      violations,
    });
  }
  return {
    summary: {
      stage: stage.name,
      entryCount: entryFiles.length,
      reachableWorkspaces: [...reachable.values()]
        .map((edge) => edge.workspace.name)
        .sort(),
    },
    violations,
  };
}

async function checkBuildStages(options: {
  readonly dockerfilePath: string;
  readonly stages: readonly DockerfileStage[];
  readonly stagesByName: ReadonlyMap<string, DockerfileStage>;
  readonly graph: WorkspaceGraph;
}): Promise<{
  readonly buildChecks: StageCheckSummary[];
  readonly violations: string[];
}> {
  const { dockerfilePath, stages, stagesByName, graph } = options;
  const buildChecks: StageCheckSummary[] = [];
  const violations: string[] = [];
  for (const stage of stages) {
    const lineage = stageLineage(stage, stagesByName, true);
    const build = await stageBuildEntries(stage, lineage, graph);
    if (build === undefined) continue;
    const { filters, mode } = buildInstall(lineage, stagesByName, build.first);
    if (filters.length === 0)
      violations.push(
        `${dockerfilePath} [stage ${stage.name}]: no bun install filters found for build entrypoints`,
      );
    const result = await checkStageReachability({
      dockerfilePath,
      stage,
      stagesByName,
      entryFiles: build.entries,
      allowedClosure:
        filters.length === 0
          ? undefined
          : workspaceDependencyClosure(filters, graph, mode),
      closureLabel: mode === "prod" ? "production" : "build",
      graph,
    });
    buildChecks.push(result.summary);
    violations.push(...result.violations);
  }
  return { buildChecks, violations };
}

async function checkRuntimeStage(options: {
  readonly dockerfilePath: string;
  readonly stagesByName: ReadonlyMap<string, DockerfileStage>;
  readonly manifestFilters: readonly string[];
  readonly graph: WorkspaceGraph;
}): Promise<{
  readonly runtimeCheck: StageCheckSummary | undefined;
  readonly violations: string[];
}> {
  const { dockerfilePath, stagesByName, manifestFilters, graph } = options;
  const runtimeStage = stagesByName.get("runtime");
  if (runtimeStage === undefined) {
    return { runtimeCheck: undefined, violations: [] };
  }
  const runtimeEntry = await resolveRuntimeEntrypoint(runtimeStage, graph);
  if (runtimeEntry === undefined) {
    return { runtimeCheck: undefined, violations: [] };
  }
  const prodDepsStage = stagesByName.get("prod-deps");
  const prodFilters =
    prodDepsStage === undefined
      ? manifestFilters
      : parseStageInstallFilters(prodDepsStage);
  const prodClosure =
    prodFilters.length > 0
      ? workspaceDependencyClosure(prodFilters, graph, "prod")
      : undefined;
  const result = await checkStageReachability({
    dockerfilePath,
    stage: runtimeStage,
    stagesByName,
    entryFiles: [runtimeEntry],
    allowedClosure: prodClosure,
    closureLabel: "production",
    graph,
  });
  return { runtimeCheck: result.summary, violations: result.violations };
}

async function extendsRootConfig(
  dir: string,
  graph: WorkspaceGraph,
): Promise<boolean> {
  if (!graph.byDir.has(dir)) return false;
  const file = Bun.file(nodePath.join(graph.repoRoot, dir, "tsconfig.json"));
  if (!(await file.exists())) return false;
  const parsed: unknown = Bun.JSONC.parse(await file.text());
  if (!isRecord(parsed))
    throw new TypeError(`${dir}/tsconfig.json must contain a JSON object`);
  const bases = parsed["extends"];
  return (Array.isArray(bases) ? bases : [bases]).some(
    (base: unknown) =>
      typeof base === "string" &&
      nodePath.posix.join(dir, base) === "tsconfig.base.json",
  );
}

/** Prisma loads the workspace tsconfig before generating its client. */
async function checkPrismaConfigs(
  stage: DockerfileStage,
  stagesByName: ReadonlyMap<string, DockerfileStage>,
  graph: WorkspaceGraph,
): Promise<string[]> {
  const missing: string[] = [];
  let workdir = "/app";
  for (const [index, line] of stage.lines.entries()) {
    const dest = /^WORKDIR\s+(\S+)$/iu.exec(line)?.[1];
    if (dest !== undefined) workdir = nodePath.posix.resolve(workdir, dest);
    if (!/^RUN\s/iu.test(line) || !line.includes("prisma")) continue;
    // Only earlier copies and this stage's ancestors supply files to RUN.
    const copied = stageCopiedPaths(
      { ...stage, lines: stage.lines.slice(0, index) },
      stagesByName,
      true,
    );
    if (copied.includes("tsconfig.base.json") || copied.includes(".")) continue;
    for (const dir of prismaWorkspaces(line, workdir)) {
      const config = `${dir}/tsconfig.json`;
      if (
        isPathCovered(config, dir, copied) &&
        (await extendsRootConfig(dir, graph))
      )
        missing.push(config);
    }
  }
  return missing;
}

export async function checkDockerfileWorkspaceCopies(options: {
  readonly dockerfilePath: string;
  readonly dockerfileText: string;
  readonly graph: WorkspaceGraph;
}): Promise<DockerfileClosureReport> {
  const { dockerfilePath, dockerfileText, graph } = options;
  const stages = parseDockerfileStages(dockerfileText);
  const stagesByName = new Map(stages.map((stage) => [stage.name, stage]));
  const manifestFilters = parseWorkspaceManifestFilters(stages);
  if (manifestFilters === undefined) {
    return {
      dockerfilePath,
      usesWorkspaceManifests: false,
      manifestFilters: [],
      buildChecks: [],
      runtimeCheck: undefined,
      violations: [],
    };
  }
  const violations: string[] = [];
  for (const stage of stages) {
    violations.push(
      ...(await checkAotCopies(dockerfilePath, stage, stagesByName, graph)),
    );
    for (const config of await checkPrismaConfigs(stage, stagesByName, graph)) {
      violations.push(
        `${dockerfilePath} [stage ${stage.name}]: missing COPY for tsconfig.base.json extended by ${config} before prisma generate`,
      );
    }
  }
  if (manifestFilters.length === 0) {
    violations.push(
      `${dockerfilePath} [stage manifests]: workspace-manifests.ts invoked with no filters`,
    );
  }
  const builds = await checkBuildStages({
    dockerfilePath,
    stages,
    stagesByName,
    graph,
  });
  const runtime = await checkRuntimeStage({
    dockerfilePath,
    stagesByName,
    manifestFilters,
    graph,
  });
  violations.push(...builds.violations, ...runtime.violations);
  return {
    dockerfilePath,
    usesWorkspaceManifests: true,
    manifestFilters,
    buildChecks: builds.buildChecks,
    runtimeCheck: runtime.runtimeCheck,
    violations,
  };
}

/** Verify every active image target maps to declared services in catalog-document.json and services.json. */
export function checkImageCatalogRegistration(options: {
  readonly targets: readonly string[];
  readonly core?: CatalogCore;
  readonly serviceCatalog?: Catalog;
}): string[] {
  const core = options.core ?? CATALOG_CORE;
  const serviceCatalog = options.serviceCatalog ?? SERVICE_CATALOG;
  const owners = publicationOwners({ core });
  const serviceIndex = new ServiceIndex(serviceCatalog);
  const violations: string[] = [];

  for (const target of options.targets) {
    const catalogOwner = firstPartyOwner(`image:${target}`, core);
    if (catalogOwner === undefined) {
      violations.push(
        `image target "${target}" has no first-party image:${target} owner in packages/ops-model/catalog-document.json`,
      );
      continue;
    }
    if (catalogOwner.lifecycle !== "active" || !owners.imageActive(target)) {
      continue;
    }
    const identity = imageIdentity(target, owners);
    if (!owners.owns(identity.serviceId)) {
      violations.push(
        `image target "${target}" resolves to non-active service "${identity.serviceId}" in packages/ops-model/catalog-document.json`,
      );
    }
    const opsService = serviceIndex.byImage(target);
    if (opsService === undefined) {
      violations.push(
        `image target "${target}" (catalog service "${catalogOwner.id}") is missing from packages/ops-model/services.json`,
      );
    } else if (opsService.id !== catalogOwner.group) {
      violations.push(
        `image target "${target}" belongs to group "${catalogOwner.group}" in catalog-document.json but service "${opsService.id}" in services.json`,
      );
    }
  }
  return violations;
}
