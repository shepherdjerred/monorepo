import path from "node:path";
import { z } from "zod";
import { lookupExecutable } from "#lib/passthrough.ts";

export type WorkspaceNode = {
  readonly name: string;
  readonly dir: string;
  readonly workspaceDependencies: readonly string[];
};

export type WorkspaceGraph = {
  readonly repoRoot: string;
  readonly packages: ReadonlyMap<string, WorkspaceNode>;
  /** Sorted by descending directory path length so nested workspaces win. */
  readonly sortedDirs: readonly {
    readonly dir: string;
    readonly name: string;
  }[];
  /** Direct reverse edges: dependency name -> workspaces declaring workspace:* on it. */
  readonly reverseEdges: ReadonlyMap<string, ReadonlySet<string>>;
};

const RootManifestSchema = z.object({
  workspaces: z.array(z.string()),
});

const DepsRecordSchema = z.record(z.string(), z.unknown()).optional();

const WorkspaceManifestSchema = z.object({
  name: z.string().min(1),
  dependencies: DepsRecordSchema,
  devDependencies: DepsRecordSchema,
  optionalDependencies: DepsRecordSchema,
  peerDependencies: DepsRecordSchema,
});

const ROOT_SCRIPTS_PACKAGE = "@shepherdjerred/root-scripts";

const EXACT_GLOBAL_ROOT_INPUTS = new Set([
  "package.json",
  "bunfig.toml",
  "turbo.json",
  ".mise.toml",
  "mise.lock",
  "global.json",
  "tsconfig.base.json",
  "vitest.config.ts",
  "knip.json",
  ".quality-baseline.json",
]);

const GLOBAL_ROOT_PREFIXES = ["patches/", "ci/", "scripts/"] as const;
const NON_GLOBAL_ROOT_DOC_OR_TEST = /\.(?:test|spec)\.[cm]?[jt]sx?$/u;

export const SYNTHESIS_WORKSPACES = new Set([
  "homelab",
  "@homelab/cdk8s",
  "@homelab/cdktn",
  "@shepherdjerred/delivery",
  "@shepherdjerred/ops-model",
  "@shepherdjerred/version-catalog",
  "@shepherdjerred/feature-flags",
]);

function pkgInput(workspaceRelPath: string): string {
  return `packages/${workspaceRelPath}`;
}

const ROOT_SCRIPTS_CONTAINER_INPUTS = [
  "docker-bake.json",
  "ci/ci-playwright/Dockerfile",
  "ci/application-image-smoke.Dockerfile",
  pkgInput("delivery/Dockerfile"),
  pkgInput("discord-plays-mario-kart/Dockerfile"),
  pkgInput("discord-plays-pokemon/Dockerfile"),
  pkgInput("homelab/images/redlib/Dockerfile"),
  pkgInput("media/Dockerfile"),
  pkgInput("scout-for-lol/packages/backend/Dockerfile"),
  pkgInput("streambot/Dockerfile"),
  pkgInput("temporal/Dockerfile"),
] as const;

const ROOT_SCRIPTS_PIN_AND_MANIFEST_INPUTS = [
  ".mise.toml",
  "global.json",
  pkgInput("version-catalog/src/catalog.json"),
  pkgInput("discord-plays-pokemon/wasm-src/upstream.json"),
  pkgInput("homelab/src/talos/liskov/patches/image.yaml"),
  pkgInput("homelab/src/talos/torvalds/patches/image.yaml"),
  pkgInput("mc-harness/src/pins.ts"),
  pkgInput("media/scripts/subtitle-requirements.txt"),
  pkgInput("the-storm/plugin/dist/build.gradle.kts"),
  pkgInput("the-storm/plugin/gradle/libs.versions.toml"),
  pkgInput("the-storm/plugin/settings.gradle.kts"),
  pkgInput("the-storm/server/plugins.json"),
  pkgInput("the-storm/tests/e2e/harness/pins.ts"),
  pkgInput("woodpecker-config-extension/src/pipeline/lanes/storm-e2e.ts"),
] as const;

const ROOT_SCRIPTS_HOST_AND_FLAG_INPUTS = [
  pkgInput("dotfiles/dot_local/bin/executable_cf"),
  pkgInput("feature-flags/src/flags-drift.ts"),
  pkgInput("feature-flags/src/flags-reconcile.ts"),
  pkgInput("feature-flags/src/managed-flag-inventory.json"),
  pkgInput("feature-flags/src/managed-flag-inventory.ts"),
  pkgInput("fonts/patch-berkeley-mono.py"),
  pkgInput("homelab/mac-ci/bootstrap.sh"),
  pkgInput("homelab/mac-ci/provision-host.sh"),
  pkgInput("homelab/src/cdk8s/src/resources/woodpecker/bun-cache-gc.sh"),
  pkgInput("macos-cross-compiler/"),
  pkgInput("tasks-for-obsidian/ios/ci_scripts/"),
  pkgInput("toolkit/src/lib/brim/capture/engine.ts"),
  pkgInput("windows-cross-compiler/"),
] as const;

/**
 * Cross-workspace files read directly by `@shepherdjerred/root-scripts` tests
 * (sorted domain union matching `scripts/verify.ts` external inputs).
 */
export const ROOT_SCRIPTS_EXTERNAL_INPUTS: readonly string[] = [
  ...ROOT_SCRIPTS_CONTAINER_INPUTS,
  ...ROOT_SCRIPTS_PIN_AND_MANIFEST_INPUTS,
  ...ROOT_SCRIPTS_HOST_AND_FLAG_INPUTS,
];

/**
 * Undeclared cross-workspace edges from `scripts/verify.ts` and
 * `ci/scripts/selectors/select-image-targets*.ts` (embedded image owners and
 * copied contracts that are not declared as `workspace:*` in `package.json`).
 */
const EXTRA_WORKSPACE_REVERSE_EDGES: Readonly<
  Record<string, readonly string[]>
> = {
  "@shepherdjerred/toolkit": ["@shepherdjerred/temporal"],
  "@arcade/frontend": ["@arcade/backend"],
  "@shepherdjerred/arcade": ["@arcade/backend"],
};

const EXTRA_PATH_REVERSE_TARGETS: readonly {
  readonly prefixes: readonly string[];
  readonly targetWorkspaces: readonly string[];
}[] = [
  {
    prefixes: ["packages/ts-mc-docs/src/content/docs/"],
    targetWorkspaces: ["@shepherdjerred/storm-theme"],
  },
  {
    prefixes: ["packages/scout-for-lol/scripts/contract-hash.ts"],
    targetWorkspaces: ["@scout-for-lol/backend"],
  },
  {
    prefixes: ["packages/scout-for-lol/tsconfig.base.json"],
    targetWorkspaces: [
      "scout-for-lol",
      "@scout-for-lol/app",
      "@scout-for-lol/backend",
      "@scout-for-lol/data",
      "@scout-for-lol/design-audit",
      "@scout-for-lol/design-system",
      "@scout-for-lol/domain",
      "@scout-for-lol/frontend",
      "@scout-for-lol/report",
      "@scout-for-lol/temporal",
      "@shepherdjerred/temporal",
    ],
  },
  {
    prefixes: ["packages/homelab/tsconfig.base.json"],
    targetWorkspaces: [
      "homelab",
      "@homelab/cdk8s",
      "@shepherdjerred/helm-types",
    ],
  },
  {
    prefixes: [
      "packages/toolkit/",
      "ci/scripts/images/harden-codex-launcher.ts",
      "packages/the-storm/maintenance-status.json",
      "packages/the-storm/server/owned/plugins/TheStorm/plot-reconcile.json",
      "packages/the-storm/server/owned/plugins/TheStorm/rwf-archive.json",
    ],
    targetWorkspaces: ["@shepherdjerred/temporal"],
  },
  {
    prefixes: [
      "packages/discord-plays-mario-kart/Dockerfile",
      "packages/discord-plays-mario-kart/spaghetti-src/",
      "packages/discord-plays-pokemon/Dockerfile",
      "packages/discord-plays-pokemon/wasm-src/",
    ],
    targetWorkspaces: ["@arcade/backend"],
  },
  {
    prefixes: ["packages/the-storm/package.json"],
    targetWorkspaces: [
      "@shepherdjerred/storm-forum",
      "@shepherdjerred/temporal",
    ],
  },
  {
    prefixes: ["packages/the-storm/public-status.json"],
    targetWorkspaces: ["@shepherdjerred/storm-forum", "homelab"],
  },
  {
    prefixes: [
      "packages/the-storm/plugin/",
      "packages/the-storm/server/",
      "packages/feature-flags/src/managed-flag-inventory.json",
      "packages/glitter-boys-launcher/.dockerignore",
      "packages/glitter-boys-launcher/Cargo.lock",
      "packages/glitter-boys-launcher/Cargo.toml",
      "packages/glitter-boys-launcher/Dockerfile",
      "packages/glitter-boys-launcher/crates/",
    ],
    targetWorkspaces: ["homelab"],
  },
];

function pathMatchesInput(filePath: string, input: string): boolean {
  return input.endsWith("/") ? filePath.startsWith(input) : filePath === input;
}

function isExcludedGlobalRootDocOrTest(filePath: string): boolean {
  return (
    (filePath.startsWith("ci/") || filePath.startsWith("scripts/")) &&
    (NON_GLOBAL_ROOT_DOC_OR_TEST.test(filePath) ||
      filePath.endsWith("/README.md") ||
      filePath === "README.md")
  );
}

export function isGlobalRootInput(filePath: string): boolean {
  return (
    !isExcludedGlobalRootDocOrTest(filePath) &&
    (EXACT_GLOBAL_ROOT_INPUTS.has(filePath) ||
      (!filePath.includes("/") && filePath.startsWith(".jscpd")) ||
      GLOBAL_ROOT_PREFIXES.some((prefix) => filePath.startsWith(prefix)))
  );
}

export function isRootScriptsDirectOrExternalInput(filePath: string): boolean {
  return (
    filePath === "scripts" ||
    filePath === "ci" ||
    filePath === "renovate.json" ||
    filePath.startsWith("scripts/") ||
    filePath.startsWith("ci/") ||
    ROOT_SCRIPTS_EXTERNAL_INPUTS.some((input) =>
      pathMatchesInput(filePath, input),
    )
  );
}

function collectWorkspaceDeps(
  manifest: z.infer<typeof WorkspaceManifestSchema>,
): string[] {
  const names = new Set<string>();
  const fields = [
    manifest.dependencies,
    manifest.devDependencies,
    manifest.optionalDependencies,
    manifest.peerDependencies,
  ];
  for (const record of fields) {
    if (record === undefined) {
      continue;
    }
    for (const [depName, spec] of Object.entries(record)) {
      if (typeof spec === "string" && spec.startsWith("workspace:")) {
        names.add(depName);
      }
    }
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

async function hasWorkspacesArray(candidateRoot: string): Promise<boolean> {
  const file = Bun.file(path.join(candidateRoot, "package.json"));
  if (!(await file.exists())) {
    return false;
  }
  const parsed = RootManifestSchema.safeParse(await file.json());
  return parsed.success;
}

export async function resolveMonorepoRoot(
  cwd = process.cwd(),
): Promise<string> {
  const git = lookupExecutable("git", Bun.env["PATH"]);
  if (git !== null) {
    const gitTop = Bun.spawnSync([git, "rev-parse", "--show-toplevel"], {
      cwd,
      stdout: "pipe",
      stderr: "ignore",
      windowsHide: true,
    });
    if (gitTop.exitCode === 0) {
      const candidate = gitTop.stdout.toString().replace(/\r?\n$/u, "");
      if (candidate.length > 0 && (await hasWorkspacesArray(candidate))) {
        return candidate;
      }
    }
  }
  const sourceFallback = path.resolve(import.meta.dir, "../../../../../..");
  if (await hasWorkspacesArray(sourceFallback)) {
    return sourceFallback;
  }
  throw new Error(
    `Could not locate monorepo root package.json from cwd ${cwd}`,
  );
}

function addReverseEdge(
  reverseMutable: Map<string, Set<string>>,
  dep: string,
  dependent: string,
): void {
  const existing = reverseMutable.get(dep);
  if (existing === undefined) {
    reverseMutable.set(dep, new Set([dependent]));
    return;
  }
  existing.add(dependent);
}

export function buildWorkspaceGraph(
  repoRoot: string,
  nodes: readonly WorkspaceNode[],
): WorkspaceGraph {
  const packages = new Map<string, WorkspaceNode>();
  const reverseMutable = new Map<string, Set<string>>();
  for (const node of nodes) {
    packages.set(node.name, { ...node, dir: node.dir.replace(/\/+$/u, "") });
    reverseMutable.set(node.name, new Set());
  }
  for (const node of packages.values()) {
    for (const dep of node.workspaceDependencies) {
      addReverseEdge(reverseMutable, dep, node.name);
    }
  }
  for (const [dep, extraDependents] of Object.entries(
    EXTRA_WORKSPACE_REVERSE_EDGES,
  )) {
    if (!packages.has(dep)) {
      continue;
    }
    for (const dependent of extraDependents) {
      if (packages.has(dependent)) {
        addReverseEdge(reverseMutable, dep, dependent);
      }
    }
  }
  const sortedDirs = [...packages.values()]
    .map((pkg) => ({ dir: pkg.dir, name: pkg.name }))
    .sort(
      (left, right) =>
        right.dir.length - left.dir.length || left.dir.localeCompare(right.dir),
    );
  return {
    repoRoot,
    packages,
    sortedDirs,
    reverseEdges: reverseMutable,
  };
}

const graphCache = new Map<string, Promise<WorkspaceGraph>>();

export function loadWorkspaceGraph(repoRoot?: string): Promise<WorkspaceGraph> {
  return (async () => {
    const resolvedRoot = repoRoot ?? (await resolveMonorepoRoot());
    const cached = graphCache.get(resolvedRoot);
    if (cached !== undefined) {
      return cached;
    }
    const promise = (async () => {
      const rootJson: unknown = await Bun.file(
        path.join(resolvedRoot, "package.json"),
      ).json();
      const rootManifest = RootManifestSchema.parse(rootJson);
      const nodes = await Promise.all(
        rootManifest.workspaces.map(async (dir): Promise<WorkspaceNode> => {
          const manifestJson: unknown = await Bun.file(
            path.join(resolvedRoot, dir, "package.json"),
          ).json();
          const manifest = WorkspaceManifestSchema.parse(manifestJson);
          return {
            name: manifest.name,
            dir,
            workspaceDependencies: collectWorkspaceDeps(manifest),
          };
        }),
      );
      return buildWorkspaceGraph(resolvedRoot, nodes);
    })();
    graphCache.set(resolvedRoot, promise);
    try {
      return await promise;
    } catch (error) {
      graphCache.delete(resolvedRoot);
      throw error;
    }
  })();
}

export function owningWorkspace(
  filePath: string,
  graph: WorkspaceGraph,
): string | null {
  if (filePath === "ci" || filePath.startsWith("ci/")) {
    return graph.packages.has(ROOT_SCRIPTS_PACKAGE)
      ? ROOT_SCRIPTS_PACKAGE
      : null;
  }
  const match = graph.sortedDirs.find(
    (entry) => filePath === entry.dir || filePath.startsWith(`${entry.dir}/`),
  );
  return match?.name ?? null;
}

export function directWorkspaces(
  paths: readonly string[],
  graph: WorkspaceGraph,
): Set<string> {
  const direct = new Set<string>();
  for (const filePath of paths) {
    const owner = owningWorkspace(filePath, graph);
    if (owner !== null) {
      direct.add(owner);
    }
  }
  return direct;
}

function collectExtraPathTargets(
  paths: readonly string[],
  graph: WorkspaceGraph,
  seeds: Set<string>,
): void {
  for (const filePath of paths) {
    for (const rule of EXTRA_PATH_REVERSE_TARGETS) {
      if (!rule.prefixes.some((prefix) => pathMatchesInput(filePath, prefix))) {
        continue;
      }
      for (const targetWorkspace of rule.targetWorkspaces) {
        if (graph.packages.has(targetWorkspace)) {
          seeds.add(targetWorkspace);
        }
      }
    }
  }
}

/**
 * Compute `ReverseClosure(paths)`: every workspace directly owned by `paths`
 * plus transitive reverse dependents.
 *
 * `@shepherdjerred/root-scripts` is depended on by `@homelab/cdk8s`, `homelab`,
 * and `@shepherdjerred/temporal`, while itself depending on shared libraries.
 * Outgoing reverse edges FROM `@shepherdjerred/root-scripts` are traversed ONLY
 * when `paths` directly touched `scripts/**` or a `ROOT_SCRIPTS_EXTERNAL_INPUTS`
 * entry, preventing `@homelab/cdk8s` from acting as a false-positive transit hub.
 */
export function reverseClosureForPaths(
  paths: readonly string[],
  graph: WorkspaceGraph,
): Set<string> {
  const seeds = directWorkspaces(paths, graph);
  const allowRootScriptsBridge = paths.some((filePath) =>
    isRootScriptsDirectOrExternalInput(filePath),
  );
  if (allowRootScriptsBridge && graph.packages.has(ROOT_SCRIPTS_PACKAGE)) {
    seeds.add(ROOT_SCRIPTS_PACKAGE);
  }
  collectExtraPathTargets(paths, graph, seeds);

  const visited = new Set<string>();
  const queue = [...seeds];
  while (queue.length > 0) {
    const current = queue.pop();
    if (current === undefined || visited.has(current)) {
      continue;
    }
    visited.add(current);
    if (current === ROOT_SCRIPTS_PACKAGE && !allowRootScriptsBridge) {
      continue;
    }
    for (const dependent of graph.reverseEdges.get(current) ?? []) {
      queue.push(dependent);
    }
  }
  return visited;
}

export function touchesSynthesisGroup(
  paths: readonly string[],
  direct: ReadonlySet<string>,
): boolean {
  for (const pkg of direct) {
    if (SYNTHESIS_WORKSPACES.has(pkg)) {
      return true;
    }
  }
  return paths.some((filePath) =>
    filePath.startsWith("packages/delivery/registrations/"),
  );
}
