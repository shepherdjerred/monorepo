#!/usr/bin/env bun

/**
 * Select the image targets whose owned workspace closure changed.
 *
 * This intentionally does not call Turbo or require node_modules. Image
 * selection happens before the expensive toolchain/install/build work, and a
 * selector failure is handled by bake-images.ts by building every target.
 */

import {
  parseLockfile,
  closureFingerprint,
  closurePackageIds,
  patchedDependencyKey,
} from "../../../packages/ops-model/src/images/image-selection-lockfile.ts";
import type {
  FilePair,
  LockfilePair,
} from "../../../packages/ops-model/src/images/image-selection-lockfile.ts";
import {
  manifestReasons,
  rootManifestChange,
} from "./select-image-targets-manifests.ts";

import {
  loadWorkspaces,
  NON_IMAGE_WORKSPACE_DIRS,
  pathMatchesPrefix,
  targetInstallClosureDirs,
  workspaceSourceChanges,
} from "./select-image-targets-workspaces.ts";
import type { WorkspacePackage } from "./select-image-targets-workspaces.ts";
import {
  ALL_IMAGE_TARGETS,
  APPLICATION_IMAGE_TARGETS,
  IMAGE_TARGET_OWNERS,
} from "../images/image-targets.ts";

import { GLOBAL_IMAGE_INPUTS } from "./select-image-targets-inputs.ts";

// These files shape every application solve. Application-only harness and
// bin-link files stay separate from GLOBAL_IMAGE_INPUTS so editing them does
// not rebuild infra; root workspace inputs that the-storm-server's
// _storm-livemap-ui stage also reads are additionally listed under infra below.
const SHARED_APPLICATION_IMAGE_INPUTS = [
  "ci/application-image-smoke.Dockerfile",
  "ci/scripts/images/application-image-runtime.ts",
  "ci/scripts/images/smoke-app-in-image.ts",
  // Every application Dockerfile projects its install closure (manifests,
  // bun.lock and patches) and completes its production tree with these.
  "ci/scripts/images/complete-bin-links.ts",
  "ci/scripts/images/workspace-manifests.ts",
  "ci/scripts/images/install-projection/install-projection.ts",
  ".dockerignore",
  "bunfig.toml",
  "tsconfig.base.json",
];

export const TARGET_PATH_PREFIXES: Readonly<Record<string, readonly string[]>> =
  {
    "storm-account": ["packages/the-storm/contracts/player-settings.json"],
    "scout-for-lol": [
      "packages/scout-for-lol/scripts/contract-hash.ts",
      "packages/scout-for-lol/tsconfig.base.json",
    ],
    // Temporal compiles toolkit into the worker image as an embedded CLI, but
    // toolkit is deliberately not a runtime workspace dependency.
    // Its dependency stage also owns the Codex launcher permission producer.
    "temporal-worker": [
      "packages/toolkit/",
      "ci/scripts/images/harden-codex-launcher.ts",
      // The runtime copies scripts/lib, and the Delivery Argo CD bundle
      // imports it, although scripts/ is no image workspace.
      "scripts/lib/",
      // The build stage compiles with Scout's TypeScript base config, gates
      // the Media regex SDK on the .mise.toml pin, and installs 7-Zip from its
      // mise.lock artifact.
      "packages/scout-for-lol/tsconfig.base.json",
      ".mise.toml",
      "mise.lock",
    ],
    // Arcade's native SpaghettiKart context is the Mario Kart Dockerfile's
    // spaghetti-builder stage, built from the pinned spaghetti-src inputs. Its
    // Emerald ABI context is the Pokemon Dockerfile's wasm-abi-test stage,
    // built from the pinned wasm-src inputs.
    arcade: [
      "packages/discord-plays-mario-kart/Dockerfile",
      "packages/discord-plays-mario-kart/spaghetti-src/",
      "packages/discord-plays-pokemon/Dockerfile",
      "packages/discord-plays-pokemon/wasm-src/",
      // The Emerald ABI gate (arcade-emerald-abi) runs vitest with the root
      // config. Only its empty marker enters the image, but a change that
      // breaks the gate must fail in its own PR.
      "vitest.config.ts",
      // The Pokemon agent's knowledge root ships in the runtime image.
      "packages/discord-plays-pokemon/.agents/",
      "packages/discord-plays-pokemon/AGENTS.md",
      "packages/discord-plays-pokemon/knowledge/",
    ],
    // analytics's build and runtime both copy the first-party site registry.
    analytics: ["config/analytics-sites.json"],
    charts: ["packages/errors-rust/"],
    "ci-cache": ["packages/errors-rust/"],
    // golink's client build and runtime both copy the platform model.
    golink: ["packages/homelab/src/platform-model.json"],
    // llm-gateway bundles the model catalog into the runtime image.
    "llm-gateway": ["packages/llm-models/src/catalog.json"],
    errors: ["ci/scripts/images/smoke/errors-postgres.ts"],
    infra: [
      "packages/homelab/src/domain-registry.json",
      "packages/homelab/src/domain-registry.ts",
      "packages/homelab/images/",
      "packages/homelab/scripts/smoke-images.ts",
      "packages/homelab/src/cdk8s/scripts/generate-caddyfile.ts",
      "packages/homelab/src/cdk8s/src/misc/common.ts",
      "packages/homelab/src/cdk8s/src/misc/s3-static-site.ts",
      "packages/homelab/src/cdk8s/src/misc/static-site-headers.ts",
      "packages/homelab/src/cdk8s/src/resources/s3-static-sites/sites.ts",
      // The site table's hostnames and buckets.
      "packages/homelab/src/platform-model.json",
      "packages/homelab/src/platform-model.ts",
      // the-storm-server's Dockerfile copies the plugin sources, server
      // bundle, and player settings contract from packages/the-storm.
      "packages/the-storm/plugin/",
      "packages/the-storm/server/",
      "packages/the-storm/contracts/player-settings.json",
      "packages/the-storm/public-status.json",
      // The Dockerfile also reads these named contexts during plugin compilation
      // and the storm-livemap UI build stage.
      "packages/feature-flags/src/managed-flag-inventory.json",
      "packages/mc-harness/src/protocol/evidence-contract.json",
      "packages/storm-brain/contracts/content-moderation.json",
      "packages/storm-livemap/",
      "packages/storm-theme/",
      "packages/loaded/",
      // _storm-livemap-ui builds from the root Bun workspace context.
      "ci/scripts/images/workspace-manifests.ts",
      "ci/scripts/images/install-projection/install-projection.ts",
      ".dockerignore",
      "bunfig.toml",
      "tsconfig.base.json",
      // glitter-boys-launcher's context is its package; the image compiles the
      // Cargo workspace there.
      "packages/glitter-boys-launcher/.dockerignore",
      "packages/glitter-boys-launcher/Cargo.lock",
      "packages/glitter-boys-launcher/Cargo.toml",
      "packages/glitter-boys-launcher/Dockerfile",
      "packages/glitter-boys-launcher/crates/",
      // launcher-core, which the service links, compiles these in with
      // include_str!.
      "packages/glitter-boys-launcher/catalog.json",
      "packages/glitter-boys-launcher/prerequisites.json",
      "packages/glitter-boys-launcher/release-profile.json",
      // Shared non-TS first-party Errors SDKs read by glitter-boys-launcher and velero-plugin.
      "packages/errors-rust/",
      "packages/errors-go/",
    ],
  };

/** Optional changed-file contents the selector attributes precisely. */
export type SelectorInputs = {
  lockfiles?: LockfilePair;
  rootPackageJson?: FilePair;
  /** Base/head of each changed tooling manifest (NON_IMAGE_WORKSPACE_DIRS). */
  toolingPackageJsons?: Readonly<Record<string, FilePair>>;
};

function lockfileChangedTargets(
  lockfiles: LockfilePair,
  packages: ReadonlyMap<string, WorkspacePackage>,
): Set<string> {
  if (lockfiles.base === null) throw new Error("base lockfile unavailable");
  const base = parseLockfile(lockfiles.base);
  const head = parseLockfile(lockfiles.head);
  const changed = new Set<string>();
  // The install closure: tooling workspaces' dependencies are installed into
  // every image whose closure depends on them, though no image copies their
  // source.
  for (const [target, owner] of Object.entries(IMAGE_TARGET_OWNERS)) {
    const closureDirs = targetInstallClosureDirs(target, owner, packages);
    const baseFp = closureFingerprint(closureDirs, base);
    const headFp = closureFingerprint(closureDirs, head);
    if (baseFp === null || headFp === null || baseFp !== headFp) {
      changed.add(target);
    }
  }
  return changed;
}

/**
 * Why each target was (or every target had to be) selected. The reasons are a
 * byproduct of the selection walk itself — this report is the ONLY place they
 * survive; stdout stays the bare target array for the shell consumers.
 */
export type SelectionReport = {
  /** Git ref the diff was computed against (null when unknown to the caller). */
  base: string | null;
  changedPaths: string[];
  /** "all" = a fail-open or global input forced every target. */
  mode: "selected" | "all";
  /** Set exactly when mode === "all": the single reason everything rebuilds. */
  globalReason: string | null;
  /** Per-target reasons; in "all" mode every target carries the global reason. */
  targets: Record<string, string[]>;
};

export type SelectionResult = {
  targets: string[];
  report: SelectionReport;
};

function allTargetsResult(
  changedPaths: readonly string[],
  globalReason: string,
): SelectionResult {
  return {
    targets: [...ALL_IMAGE_TARGETS],
    report: {
      base: null,
      changedPaths: [...changedPaths],
      mode: "all",
      globalReason,
      targets: Object.fromEntries(
        ALL_IMAGE_TARGETS.map((target) => [target, [globalReason]]),
      ),
    },
  };
}

function addReason(
  reasons: Map<string, string[]>,
  target: string,
  reason: string,
): void {
  const existing = reasons.get(target);
  if (existing === undefined) {
    reasons.set(target, [reason]);
  } else if (!existing.includes(reason)) {
    existing.push(reason);
  }
}

function globalInputReason(changedPaths: readonly string[]): string | null {
  for (const path of changedPaths) {
    const prefix = GLOBAL_IMAGE_INPUTS.find((candidate) =>
      pathMatchesPrefix(path, candidate),
    );
    if (prefix !== undefined) {
      return `global image input changed: ${path} (matches ${prefix})`;
    }
  }
  return null;
}

function addClosureReasons(
  changedPaths: readonly string[],
  packages: ReadonlyMap<string, WorkspacePackage>,
  reasons: Map<string, string[]>,
): void {
  for (const { target, path, dir } of workspaceSourceChanges(
    changedPaths,
    IMAGE_TARGET_OWNERS,
    packages,
  )) {
    addReason(reasons, target, `workspace closure: ${path} under ${dir}/`);
  }
}

function addPrefixReasons(
  changedPaths: readonly string[],
  reasons: Map<string, string[]>,
): void {
  for (const [target, prefixes] of Object.entries(TARGET_PATH_PREFIXES)) {
    for (const path of changedPaths) {
      const prefix = prefixes.find((candidate) =>
        pathMatchesPrefix(path, candidate),
      );
      if (prefix !== undefined) {
        addReason(
          reasons,
          target,
          `configured extra input: ${path} (matches ${prefix})`,
        );
      }
    }
  }
}

function addSharedApplicationReasons(
  changedPaths: readonly string[],
  reasons: Map<string, string[]>,
): void {
  for (const path of changedPaths) {
    const input = SHARED_APPLICATION_IMAGE_INPUTS.find((candidate) =>
      pathMatchesPrefix(path, candidate),
    );
    if (input === undefined) continue;
    for (const target of APPLICATION_IMAGE_TARGETS) {
      addReason(
        reasons,
        target,
        `shared application image input: ${path} (matches ${input})`,
      );
    }
  }
}

// Attribute each changed patch file to the images whose closure contains the
// patched dependency, via the HEAD manifest + HEAD lockfile (a patch-content
// edit doesn't touch bun.lock, so this reads HEAD state directly). Throws on
// any surprise; the orchestrator fails OPEN to every target.
async function addPatchReasons(options: {
  patchPaths: readonly string[];
  repoRoot: string;
  packages: ReadonlyMap<string, WorkspacePackage>;
  reasons: Map<string, string[]>;
  inputs: SelectorInputs | undefined;
}): Promise<void> {
  const { patchPaths, repoRoot, packages, reasons, inputs } = options;
  const manifestHead =
    inputs?.rootPackageJson?.head ??
    (await Bun.file(`${repoRoot}/package.json`).text());
  const lockHead =
    inputs?.lockfiles?.head ?? (await Bun.file(`${repoRoot}/bun.lock`).text());
  const lock = parseLockfile(lockHead);
  const closureIds = new Map<string, Set<string>>();
  for (const [target, owner] of Object.entries(IMAGE_TARGET_OWNERS)) {
    const dirs = targetInstallClosureDirs(target, owner, packages);
    const ids = closurePackageIds(dirs, lock);
    if (ids === null) {
      throw new Error(`closure dirs missing from lockfile for ${target}`);
    }
    closureIds.set(target, ids);
  }
  for (const path of patchPaths) {
    const key = patchedDependencyKey(path, manifestHead);
    if (key === null) {
      throw new Error(`no patchedDependencies entry for ${path}`);
    }
    for (const [target, ids] of closureIds) {
      if (ids.has(key)) {
        addReason(
          reasons,
          target,
          `patched dependency ${key} (${path}) in closure`,
        );
      }
    }
  }
}

// Attribute the lockfile diff to image closures via resolved-dependency
// fingerprints. Throws on any surprise (schema drift, unreadable base,
// resolution miss); the orchestrator fails OPEN to every target — selection
// can only save work, never omit a required image.
function addLockfileReasons(
  packages: ReadonlyMap<string, WorkspacePackage>,
  reasons: Map<string, string[]>,
  inputs?: SelectorInputs,
): void {
  if (inputs?.lockfiles === undefined) {
    throw new Error("bun.lock changed but no lockfile contents provided");
  }
  for (const target of lockfileChangedTargets(inputs.lockfiles, packages)) {
    addReason(
      reasons,
      target,
      "resolved dependency closure changed in bun.lock",
    );
  }
}

function selectedResult(
  changedPaths: readonly string[],
  reasons: ReadonlyMap<string, string[]>,
): SelectionResult {
  const targets = [...reasons.keys()].sort();
  return {
    targets,
    report: {
      base: null,
      changedPaths: [...changedPaths],
      mode: "selected",
      globalReason: null,
      targets: Object.fromEntries(
        targets.map((target) => {
          const targetReasons = reasons.get(target);
          if (targetReasons === undefined) {
            throw new Error(`missing reasons for selected target ${target}`);
          }
          return [target, targetReasons];
        }),
      ),
    },
  };
}

export async function selectImageTargetsWithReasons(
  changedPaths: readonly string[],
  repoRoot = process.cwd(),
  inputs?: SelectorInputs,
): Promise<SelectionResult> {
  const globalReason = globalInputReason(changedPaths);
  if (globalReason !== null) {
    return allTargetsResult(changedPaths, globalReason);
  }

  const rootManifest = rootManifestChange(
    changedPaths,
    inputs?.rootPackageJson,
  );
  if (rootManifest.globalReason !== null) {
    return allTargetsResult(changedPaths, rootManifest.globalReason);
  }

  const packages = await loadWorkspaces(repoRoot);
  const reasons = new Map<string, string[]>();
  addClosureReasons(changedPaths, packages, reasons);
  addPrefixReasons(changedPaths, reasons);
  addSharedApplicationReasons(changedPaths, reasons);
  for (const { target, reason } of manifestReasons({
    changedPaths,
    packages,
    addedWorkspaces: rootManifest.addedWorkspaces,
    toolingManifests: inputs?.toolingPackageJsons ?? {},
  })) {
    addReason(reasons, target, reason);
  }

  const patchPaths = changedPaths.filter((path) => path.startsWith("patches/"));
  if (patchPaths.length > 0) {
    try {
      await addPatchReasons({
        patchPaths,
        repoRoot,
        packages,
        reasons,
        inputs,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        `select-image-targets: patch attribution failed (${message}); selecting ALL targets`,
      );
      return allTargetsResult(
        changedPaths,
        `patch attribution failed (${message}); fail-open`,
      );
    }
  }

  if (changedPaths.includes("bun.lock")) {
    try {
      addLockfileReasons(packages, reasons, inputs);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        `select-image-targets: lockfile attribution failed (${message}); selecting ALL targets`,
      );
      return allTargetsResult(
        changedPaths,
        `lockfile attribution failed (${message}); fail-open`,
      );
    }
  }

  return selectedResult(changedPaths, reasons);
}

export async function selectImageTargets(
  changedPaths: readonly string[],
  repoRoot = process.cwd(),
  inputs?: SelectorInputs,
): Promise<string[]> {
  const { targets } = await selectImageTargetsWithReasons(
    changedPaths,
    repoRoot,
    inputs,
  );
  return targets;
}

export async function changedPathsSince(
  base: string,
  repoRoot = process.cwd(),
): Promise<string[]> {
  const proc = Bun.spawn(
    ["git", "diff", "--no-renames", "--name-only", "-z", base, "HEAD"],
    {
      cwd: repoRoot,
      stdout: "pipe",
      stderr: "inherit",
    },
  );
  const stdout = await new Response(proc.stdout).text();
  const exitCode = await proc.exited;
  if (exitCode !== 0) {
    throw new Error(`git diff failed with exit code ${exitCode.toString()}`);
  }
  return stdout.split("\0").filter((path) => path.length > 0);
}

async function baseFile(
  base: string,
  path: string,
  repoRoot = process.cwd(),
): Promise<string | null> {
  const proc = Bun.spawn(["git", "show", `${base}:${path}`], {
    cwd: repoRoot,
    stdout: "pipe",
    stderr: "inherit",
  });
  const stdout = await new Response(proc.stdout).text();
  const exitCode = await proc.exited;
  return exitCode === 0 ? stdout : null;
}

async function changedFilePair(base: string, path: string): Promise<FilePair> {
  return {
    base: await baseFile(base, path),
    head: await Bun.file(path).text(),
  };
}

async function main(): Promise<void> {
  const baseFlag = Bun.argv.indexOf("--base");
  const base = baseFlag === -1 ? undefined : Bun.argv[baseFlag + 1];
  if (base === undefined || base === "") {
    console.error(
      "Usage: select-image-targets.ts --base <git-ref> [--reasons-out <file>]",
    );
    process.exit(2);
  }
  // Justification side channel: stdout is a strict one-line JSON-array
  // contract (bake-images.ts jq-validates it; ci-changed.ts string-compares
  // it), so the per-target reasons report goes to a file instead.
  const reasonsFlag = Bun.argv.indexOf("--reasons-out");
  const reasonsOut = reasonsFlag === -1 ? undefined : Bun.argv[reasonsFlag + 1];
  if (reasonsFlag !== -1 && (reasonsOut === undefined || reasonsOut === "")) {
    console.error("--reasons-out requires a file path");
    process.exit(2);
  }
  const changedPaths = await changedPathsSince(base);
  const inputs: SelectorInputs = {};
  if (changedPaths.includes("bun.lock"))
    inputs.lockfiles = await changedFilePair(base, "bun.lock");
  if (changedPaths.includes("package.json"))
    inputs.rootPackageJson = await changedFilePair(base, "package.json");
  const toolingPackageJsons: Record<string, FilePair> = {};
  for (const dir of NON_IMAGE_WORKSPACE_DIRS) {
    const manifest = `${dir}package.json`;
    if (changedPaths.includes(manifest))
      toolingPackageJsons[manifest] = await changedFilePair(base, manifest);
  }
  inputs.toolingPackageJsons = toolingPackageJsons;
  const { targets, report } = await selectImageTargetsWithReasons(
    changedPaths,
    process.cwd(),
    inputs,
  );
  if (reasonsOut !== undefined)
    await Bun.write(reasonsOut, JSON.stringify({ ...report, base }, null, 2));
  console.log(JSON.stringify(targets));
}

if (import.meta.main) await main();
