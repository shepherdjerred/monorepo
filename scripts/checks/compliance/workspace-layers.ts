/**
 * Enforces acyclic, downward-only `workspace:*` dependency tiers across the
 * monorepo's declared workspaces.
 *
 * Tiers (lowest to highest):
 *   0: foundation-lib      — core shared libraries, configs, protocols, tooling
 *   1: domain-lib          — domain-specific shared libraries, clients, themes
 *   2: service-or-console  — deployable services, consoles, bots, sites, apps
 *   3: orchestrator-or-cli — top-level orchestrators, CLIs, IaC, repo scripts
 *
 * Rules on `dependencies` and `peerDependencies` using `workspace:`:
 *   1. No upward dependencies (`targetTier > sourceTier`).
 *   2. No sibling service-to-service dependencies (`service-or-console` -> `service-or-console`).
 *   3. No circular `workspace:` dependency cycles across workspaces.
 *   4. Every workspace in root `package.json` must have a tier assignment, and
 *      every tier entry must match an existing workspace.
 *   5. Existing violations live in `WORKSPACE_LAYER_ALLOWLIST`, which only
 *      shrinks: stale entries fail compliance.
 */

export type WorkspaceTier =
  | "foundation-lib"
  | "domain-lib"
  | "service-or-console"
  | "orchestrator-or-cli";

export const WORKSPACE_TIER_RANK: Readonly<Record<WorkspaceTier, number>> = {
  "foundation-lib": 0,
  "domain-lib": 1,
  "service-or-console": 2,
  "orchestrator-or-cli": 3,
};

export type WorkspacePackageManifest = {
  readonly name?: string | undefined;
  readonly dependencies?: Readonly<Record<string, string>> | undefined;
  readonly peerDependencies?: Readonly<Record<string, string>> | undefined;
};

export type WorkspaceLayerOptions = {
  readonly tiers?: Readonly<Record<string, WorkspaceTier>> | undefined;
  readonly allowlist?: Readonly<Record<string, string>> | undefined;
};

export const WORKSPACE_TIERS: Readonly<Record<string, WorkspaceTier>> = {
  "packages/agent-identity": "foundation-lib",
  "packages/agents": "service-or-console",
  "packages/alert-dashboard": "service-or-console",
  "packages/analytics": "service-or-console",
  "packages/analytics-client": "foundation-lib",
  "packages/antispam": "service-or-console",
  "packages/arcade": "service-or-console",
  "packages/arcade/packages/backend": "service-or-console",
  "packages/arcade/packages/common": "domain-lib",
  "packages/arcade/packages/frontend": "service-or-console",
  "packages/architecture": "foundation-lib",
  "packages/artifacts": "service-or-console",
  "packages/astro-opengraph-images": "foundation-lib",
  "packages/better-skill-capped": "service-or-console",
  "packages/better-skill-capped-manifest": "domain-lib",
  "packages/browser": "domain-lib",
  "packages/browser-feedback": "service-or-console",
  "packages/errors-config": "foundation-lib",
  "packages/charts": "service-or-console",
  "packages/ci-cache": "service-or-console",
  "packages/code-review": "foundation-lib",
  "packages/config": "foundation-lib",
  "packages/console-audit": "foundation-lib",
  "packages/console-client": "foundation-lib",
  "packages/console-server": "foundation-lib",
  "packages/console-ui": "foundation-lib",
  "packages/cooklang-for-obsidian": "service-or-console",
  "packages/cooklang-rich-preview": "service-or-console",
  "packages/cross-compilers-site": "service-or-console",
  "packages/delivery": "service-or-console",
  "packages/discord-plays-core": "domain-lib",
  "packages/discord-plays-mario-kart": "service-or-console",
  "packages/discord-plays-mario-kart/packages/backend": "service-or-console",
  "packages/discord-plays-mario-kart/packages/common": "domain-lib",
  "packages/discord-plays-pokemon": "service-or-console",
  "packages/discord-plays-pokemon/packages/backend": "service-or-console",
  "packages/discord-plays-pokemon/packages/common": "domain-lib",
  "packages/discord-plays-web": "domain-lib",
  "packages/discord-stream-lifecycle": "domain-lib",
  "packages/discord-user-gateway": "domain-lib",
  "packages/discord-video-stream": "domain-lib",
  "packages/docs/wiki": "service-or-console",
  "packages/dotfiles": "orchestrator-or-cli",
  "packages/dotfiles-windows": "orchestrator-or-cli",
  "packages/errors": "service-or-console",
  "packages/errors-go": "foundation-lib",
  "packages/errors-rust": "foundation-lib",
  "packages/errors-swift": "foundation-lib",
  "packages/experiments": "service-or-console",
  "packages/facet-protocol": "foundation-lib",
  "packages/feature-flags": "foundation-lib",
  "packages/feeds": "service-or-console",
  "packages/finance": "service-or-console",
  "packages/flags": "service-or-console",
  "packages/glitter": "service-or-console",
  "packages/glitter-boys": "service-or-console",
  "packages/glitter-boys-launcher": "service-or-console",
  "packages/glitter-context": "domain-lib",
  "packages/golink": "service-or-console",
  "packages/hkctl": "orchestrator-or-cli",
  "packages/home-assistant": "domain-lib",
  "packages/homelab": "orchestrator-or-cli",
  "packages/homelab-cdktn": "orchestrator-or-cli",
  "packages/homelab/images/caddy-s3proxy/plugin": "service-or-console",
  "packages/homelab/src/cdk8s": "orchestrator-or-cli",
  "packages/homelab/src/helm-types": "foundation-lib",
  "packages/homelab/src/talos/seccomp": "service-or-console",
  "packages/incidents": "service-or-console",
  "packages/iris-daemon": "service-or-console",
  "packages/iris-protocol": "foundation-lib",
  "packages/iris-ui": "domain-lib",
  "packages/iris-web": "service-or-console",
  "packages/landing-pages": "service-or-console",
  "packages/leetcode": "service-or-console",
  "packages/llm-gateway": "service-or-console",
  "packages/llm-models": "foundation-lib",
  "packages/llm-observability": "foundation-lib",
  "packages/llm-policy": "foundation-lib",
  "packages/llm-runtime": "foundation-lib",
  "packages/loaded": "foundation-lib",
  "packages/macos-cross-compiler": "foundation-lib",
  "packages/macos-machine-vitals": "service-or-console",
  "packages/mail": "service-or-console",
  "packages/mailbox": "service-or-console",
  "packages/mc-build": "domain-lib",
  "packages/mc-harness": "orchestrator-or-cli",
  "packages/media": "service-or-console",
  "packages/merge": "service-or-console",
  "packages/monarch": "service-or-console",
  "packages/native-release": "foundation-lib",
  "packages/ops-clients": "domain-lib",
  "packages/ops-model": "foundation-lib",
  "packages/orange": "service-or-console",
  "packages/otel-rust": "foundation-lib",
  "packages/oxlint-config": "foundation-lib",
  "packages/pr-fleet-controller": "orchestrator-or-cli",
  "packages/pr-fleet-controller/packages/web": "service-or-console",
  "packages/prisma-migrator": "foundation-lib",
  "packages/release-tools": "foundation-lib",
  "packages/resume": "service-or-console",
  "packages/s3-signed-request": "foundation-lib",
  "packages/scout-for-lol": "service-or-console",
  "packages/scout-for-lol/packages/app": "service-or-console",
  "packages/scout-for-lol/packages/backend": "service-or-console",
  "packages/scout-for-lol/packages/data": "domain-lib",
  "packages/scout-for-lol/packages/design-audit": "domain-lib",
  "packages/scout-for-lol/packages/design-system": "domain-lib",
  "packages/scout-for-lol/packages/desktop": "service-or-console",
  "packages/scout-for-lol/packages/docs-site": "service-or-console",
  "packages/scout-for-lol/packages/domain": "domain-lib",
  "packages/scout-for-lol/packages/frontend": "service-or-console",
  "packages/scout-for-lol/packages/report": "domain-lib",
  "packages/scout-for-lol/packages/temporal": "domain-lib",
  "packages/script-kit": "foundation-lib",
  "packages/security": "service-or-console",
  "packages/sjer.red": "service-or-console",
  "packages/starlight-karma-bot": "service-or-console",
  "packages/statically-typed": "foundation-lib",
  "packages/stocks-sjer-red": "service-or-console",
  "packages/storm-account": "service-or-console",
  "packages/storm-brain": "service-or-console",
  "packages/storm-forum": "service-or-console",
  "packages/storm-livemap": "service-or-console",
  "packages/storm-stats": "service-or-console",
  "packages/storm-theme": "domain-lib",
  "packages/streambot": "service-or-console",
  "packages/support": "service-or-console",
  "packages/swift-config": "foundation-lib",
  "packages/tasknotes-macos": "service-or-console",
  "packages/tasknotes-server": "service-or-console",
  "packages/tasknotes-web": "service-or-console",
  "packages/tasknotes-windows": "service-or-console",
  "packages/tasks-for-obsidian": "service-or-console",
  "packages/temporal": "orchestrator-or-cli",
  "packages/temporal-observability": "foundation-lib",
  "packages/terraform-provider-apple": "orchestrator-or-cli",
  "packages/terraform-provider-asuswrt": "orchestrator-or-cli",
  "packages/test-engine": "service-or-console",
  "packages/test-postgres": "foundation-lib",
  "packages/text": "foundation-lib",
  "packages/the-storm": "domain-lib",
  "packages/toolkit": "orchestrator-or-cli",
  "packages/tracker": "service-or-console",
  "packages/ts-mc-docs": "service-or-console",
  "packages/unix-socket-daemon": "foundation-lib",
  "packages/version-catalog": "foundation-lib",
  "packages/voice-assistant": "domain-lib",
  "packages/webring": "domain-lib",
  "packages/windows-cross-compiler": "foundation-lib",
  "packages/woodpecker-config-extension": "service-or-console",
  scripts: "orchestrator-or-cli",
};

/**
 * Existing upward or cross-service `workspace:*` runtime dependencies present
 * when this gate landed. This list only shrinks: removing an edge requires
 * deleting its entry here, and any new violation fails compliance.
 */
export const WORKSPACE_LAYER_ALLOWLIST: Readonly<Record<string, string>> = {
  "packages/alert-dashboard -> packages/agents": "Hub imports agents console",
  "packages/alert-dashboard -> packages/experiments":
    "Hub imports experiments service",
  "packages/alert-dashboard -> packages/flags": "Hub imports flags service",
  "packages/alert-dashboard -> packages/incidents":
    "Hub imports incidents service",
  "packages/alert-dashboard -> packages/mail": "Hub imports mail service",
  "packages/alert-dashboard -> packages/merge": "Hub imports merge console",
  "packages/alert-dashboard -> packages/security":
    "Hub imports security service",
  "packages/arcade/packages/backend -> packages/discord-plays-mario-kart/packages/backend":
    "Arcade composes mario-kart backend",
  "packages/arcade/packages/backend -> packages/discord-plays-pokemon/packages/backend":
    "Arcade composes pokemon backend",
  "packages/errors -> packages/mail": "Errors imports mail service client",
  "packages/experiments -> packages/flags":
    "Experiments imports flags service client",
  "packages/glitter-boys -> packages/glitter-boys-launcher":
    "Glitter Boys site imports launcher metadata",
  "packages/glitter-boys-launcher -> scripts":
    "Launcher imports root release helper",
  "packages/media -> packages/mail": "Media imports mail service client",
  "packages/ops-clients -> packages/analytics":
    "Ops clients imports analytics router contract",
  "packages/ops-clients -> packages/tracker":
    "Ops clients imports tracker router contract",
  "packages/pr-fleet-controller/packages/web -> packages/pr-fleet-controller":
    "PR fleet web imports controller types",
  "packages/scout-for-lol/packages/app -> packages/scout-for-lol/packages/backend":
    "Scout web app imports backend router contract",
  "packages/scout-for-lol/packages/desktop -> scripts":
    "Scout desktop imports root release helper",
  "packages/support -> packages/flags": "Support imports flags service client",
  "packages/ts-mc-docs -> packages/mc-harness":
    "Minecraft docs imports mc-harness utilities",
};

type WorkspaceDepEdge = {
  readonly source: string;
  readonly target: string;
  readonly depName: string;
  readonly field: "dependencies" | "peerDependencies";
};

function edgesForManifest(
  source: string,
  manifest: WorkspacePackageManifest,
  nameToDir: ReadonlyMap<string, string>,
): WorkspaceDepEdge[] {
  const edges: WorkspaceDepEdge[] = [];
  for (const field of ["dependencies", "peerDependencies"] as const) {
    const record = manifest[field];
    if (record === undefined) continue;
    for (const depName of Object.keys(record).toSorted()) {
      const spec = record[depName];
      const target =
        spec?.startsWith("workspace:") === true
          ? nameToDir.get(depName)
          : undefined;
      if (target !== undefined) {
        edges.push({ source, target, depName, field });
      }
    }
  }
  return edges;
}

function collectRuntimeEdges(
  packages: ReadonlyMap<string, WorkspacePackageManifest>,
): WorkspaceDepEdge[] {
  const nameToDir = new Map<string, string>();
  for (const [directory, manifest] of packages) {
    if (manifest.name !== undefined) nameToDir.set(manifest.name, directory);
  }
  return [...packages.keys()].toSorted().flatMap((source) => {
    const manifest = packages.get(source);
    return manifest === undefined
      ? []
      : edgesForManifest(source, manifest, nameToDir);
  });
}

function canonicalCycleKey(cycleNodes: readonly string[]): string {
  let minIndex = 0;
  for (let i = 1; i < cycleNodes.length; i += 1) {
    if ((cycleNodes[i] ?? "") < (cycleNodes[minIndex] ?? "")) minIndex = i;
  }
  const rotated = [
    ...cycleNodes.slice(minIndex),
    ...cycleNodes.slice(0, minIndex),
  ];
  return [...rotated, rotated[0]].join(" -> ");
}

function collectCycleErrors(
  directories: readonly string[],
  edges: readonly WorkspaceDepEdge[],
): string[] {
  const adjacency = new Map<string, string[]>();
  for (const dir of directories) adjacency.set(dir, []);
  for (const edge of edges) {
    const list = adjacency.get(edge.source);
    if (list !== undefined && !list.includes(edge.target)) {
      list.push(edge.target);
    }
  }

  const state = new Map<string, "visiting" | "visited">();
  const cycles = new Set<string>();

  function visit(node: string, stack: string[]): void {
    state.set(node, "visiting");
    stack.push(node);
    for (const neighbor of adjacency.get(node) ?? []) {
      const neighborState = state.get(neighbor);
      if (neighborState === "visiting") {
        const start = stack.indexOf(neighbor);
        cycles.add(canonicalCycleKey(stack.slice(start)));
      } else if (neighborState === undefined) {
        visit(neighbor, stack);
      }
    }
    stack.pop();
    state.set(node, "visited");
  }

  for (const dir of directories) {
    if (state.get(dir) === undefined) visit(dir, []);
  }
  return [...cycles]
    .toSorted()
    .map((cycle) => `circular workspace dependency cycle: ${cycle}`);
}

function edgeViolationMessage(
  edge: WorkspaceDepEdge,
  sourceTier: WorkspaceTier,
  targetTier: WorkspaceTier,
): string | undefined {
  const sourceRank = WORKSPACE_TIER_RANK[sourceTier];
  const targetRank = WORKSPACE_TIER_RANK[targetTier];
  if (targetRank > sourceRank) {
    return `${edge.source} (${sourceTier}, tier ${String(sourceRank)}) cannot depend on ${edge.target} (${targetTier}, tier ${String(targetRank)}) via ${edge.field} "${edge.depName}"`;
  }
  if (
    sourceTier === "service-or-console" &&
    targetTier === "service-or-console" &&
    edge.source !== edge.target
  ) {
    return `${edge.source} (${sourceTier}) cannot depend on sibling service ${edge.target} (${targetTier}) via ${edge.field} "${edge.depName}"`;
  }
  return undefined;
}

function collectTierCoverageErrors(
  sortedDirs: readonly string[],
  packages: ReadonlyMap<string, WorkspacePackageManifest>,
  tiers: Readonly<Record<string, WorkspaceTier>>,
): string[] {
  const missing = sortedDirs
    .filter((directory) => tiers[directory] === undefined)
    .map(
      (directory) =>
        `workspace ${directory} has no tier assignment in WORKSPACE_TIERS`,
    );
  const stale = Object.keys(tiers)
    .toSorted()
    .filter((directory) => !packages.has(directory))
    .map(
      (directory) =>
        `stale workspace tier entry ${directory}: workspace does not exist in package.json; remove it from WORKSPACE_TIERS`,
    );
  return [...missing, ...stale];
}

function collectEdgeLayerErrors(
  edges: readonly WorkspaceDepEdge[],
  tiers: Readonly<Record<string, WorkspaceTier>>,
  allowlist: Readonly<Record<string, string>>,
): string[] {
  const errors: string[] = [];
  const usedAllowlist = new Set<string>();
  for (const edge of edges) {
    const sourceTier = tiers[edge.source];
    const targetTier = tiers[edge.target];
    if (sourceTier === undefined || targetTier === undefined) continue;
    const violation = edgeViolationMessage(edge, sourceTier, targetTier);
    if (violation === undefined) continue;
    const key = `${edge.source} -> ${edge.target}`;
    if (allowlist[key] === undefined) {
      errors.push(violation);
    } else {
      usedAllowlist.add(key);
    }
  }
  for (const key of Object.keys(allowlist).toSorted()) {
    if (!usedAllowlist.has(key)) {
      errors.push(
        `stale workspace layer allowlist entry "${key}": edge is no longer a layer violation; remove it from WORKSPACE_LAYER_ALLOWLIST`,
      );
    }
  }
  return errors;
}

export function collectWorkspaceLayerErrors(
  packages: ReadonlyMap<string, WorkspacePackageManifest>,
  options: WorkspaceLayerOptions = {},
): string[] {
  const tiers = options.tiers ?? WORKSPACE_TIERS;
  const allowlist = options.allowlist ?? WORKSPACE_LAYER_ALLOWLIST;
  const sortedDirs = [...packages.keys()].toSorted();
  const edges = collectRuntimeEdges(packages);
  return [
    ...collectTierCoverageErrors(sortedDirs, packages, tiers),
    ...collectEdgeLayerErrors(edges, tiers, allowlist),
    ...collectCycleErrors(sortedDirs, edges),
  ];
}
