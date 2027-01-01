#!/usr/bin/env bun

/**
 * Project the install inputs one image's filtered `bun install` needs.
 *
 * Application Dockerfiles run this in a cheap `manifests` stage that sees every
 * workspace manifest, the root `bun.lock` and `patches/`, then their install
 * stages copy only `install/`. BuildKit keys that copy on content, so unrelated
 * lockfile edits and changes to build or test scripts can reuse the install.
 * After installing, overlay `workspaces/` to restore the exact original
 * manifests for builds and runtime, without reintroducing root tooling.
 *
 * The closure is the same `workspace:` walk image selection attributes (every
 * dependency field, transitively), so the install sees a superset of what each
 * filter links.
 *
 * Usage: bun workspace-manifests.ts <workspace-root> <output-root> <filter>...
 */

import { copyFile, mkdir } from "node:fs/promises";
import path from "node:path";
import {
  OPTIONAL_PEER_ANCHOR_DIR,
  projectInstallInputs,
} from "./install-projection/install-projection.ts";
import { isRecord } from "../../../packages/ops-model/src/images/image-selection-lockfile.ts";
import {
  dependencyClosure,
  loadWorkspaces,
  type WorkspacePackage,
} from "../selectors/select-image-targets-workspaces.ts";

/** Root-relative manifest paths for the closure of Bun `--filter` name globs. */
export function closureManifestPaths(
  filters: readonly string[],
  packages: ReadonlyMap<string, WorkspacePackage>,
): string[] {
  if (filters.length === 0) throw new Error("at least one filter is required");
  const closure = new Set<string>();
  for (const filter of filters) {
    const glob = new Bun.Glob(filter);
    const matches = [...packages.keys()].filter((name) => glob.match(name));
    if (matches.length === 0) {
      throw new Error(`install filter matches no workspace: ${filter}`);
    }
    for (const match of matches) {
      for (const name of dependencyClosure(match, packages)) closure.add(name);
    }
  }
  const manifests = [...closure].map((name) => {
    const workspace = packages.get(name);
    if (workspace === undefined) {
      throw new Error(`workspace disappeared while projecting: ${name}`);
    }
    return `${workspace.dir}package.json`;
  });
  return ["package.json", ...manifests.sort()];
}

async function copyInto(
  workspaceRoot: string,
  outputRoot: string,
  file: string,
): Promise<void> {
  const destination = path.join(outputRoot, file);
  await mkdir(path.dirname(destination), { recursive: true });
  await copyFile(path.join(workspaceRoot, file), destination);
}

export async function readWorkspaceManifests(
  workspaceRoot: string,
  dirs: readonly string[],
): Promise<Map<string, string>> {
  const manifests = new Map<string, string>();
  for (const dir of dirs) {
    const text = await Bun.file(
      path.join(workspaceRoot, dir, "package.json"),
    ).text();
    manifests.set(dir, text);
  }
  return manifests;
}

/** Write the install inputs and original manifests. Return the install paths. */
export async function writeClosureManifests(
  workspaceRoot: string,
  destination: string,
  filters: readonly string[],
): Promise<string[]> {
  const outputRoot = path.join(destination, "install");
  const rootManifest = await Bun.file(
    path.join(workspaceRoot, "package.json"),
  ).text();
  const root: unknown = JSON.parse(rootManifest);
  const rootName = isRecord(root) ? root["name"] : undefined;
  for (const filter of filters) {
    // Bun.Glob#match returns a boolean; it is not String#match.
    const selectsRoot =
      typeof rootName === "string" && new Bun.Glob(filter).match(rootName);
    if (selectsRoot) {
      throw new Error(`install filter selects the root workspace: ${filter}`);
    }
  }
  const manifests = closureManifestPaths(
    filters,
    await loadWorkspaces(workspaceRoot),
  ).filter((manifest) => manifest !== "package.json");
  const workspaceManifests = await readWorkspaceManifests(
    workspaceRoot,
    manifests.map((manifest) => path.dirname(manifest)),
  );
  const projection = projectInstallInputs({
    rootManifest,
    lockfile: await Bun.file(path.join(workspaceRoot, "bun.lock")).text(),
    workspaceManifests,
  });
  for (const [dir, manifest] of projection.workspaceManifests) {
    await Bun.write(path.join(outputRoot, dir, "package.json"), manifest);
  }
  for (const [dir, manifest] of workspaceManifests) {
    await Bun.write(
      path.join(destination, "workspaces", dir, "package.json"),
      manifest,
    );
  }
  for (const patch of projection.patches) {
    await copyInto(workspaceRoot, outputRoot, patch);
  }
  await Bun.write(path.join(outputRoot, "package.json"), projection.manifest);
  await Bun.write(path.join(outputRoot, "bun.lock"), projection.lockfile);
  const anchor: string[] = [];
  if (projection.anchorManifest !== undefined) {
    const file = `${OPTIONAL_PEER_ANCHOR_DIR}/package.json`;
    await Bun.write(path.join(outputRoot, file), projection.anchorManifest);
    anchor.push(file);
  }
  return [
    "package.json",
    "bun.lock",
    ...projection.patches,
    ...anchor,
    ...manifests,
  ];
}

if (import.meta.main) {
  const [workspaceRoot, outputRoot, ...filters] = Bun.argv.slice(2);
  if (workspaceRoot === undefined || outputRoot === undefined) {
    throw new Error(
      "usage: workspace-manifests.ts <workspace-root> <output-root> <filter>...",
    );
  }
  const manifests = await writeClosureManifests(
    workspaceRoot,
    outputRoot,
    filters,
  );
  console.log(`install closure: ${manifests.join(" ")}`);
}
