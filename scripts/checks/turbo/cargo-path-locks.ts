/**
 * Cargo locks a path dependency in the consuming workspace. A package already
 * present in that lock can still be missing from the path crate's own edges.
 * Prove only unconditional dependencies and explicit feature -> dep: links.
 */
import path from "node:path";
import { z } from "zod";

import {
  cargoPathDependencies,
  type Manifest,
  type Manifests,
  workspaceRoot,
} from "./cargo-path-inputs.ts";

const LockedPackage = z.object({
  name: z.string(),
  version: z.string(),
  source: z.string().optional(),
  dependencies: z.array(z.string()).optional(),
});
type LockedPackage = z.infer<typeof LockedPackage>;
const Lock = z.object({
  version: z.literal([3, 4]),
  package: z.array(LockedPackage).min(1),
});

function parseLock(file: string, text: string): LockedPackage[] {
  try {
    return Lock.parse(Bun.TOML.parse(text)).package;
  } catch (error) {
    throw new Error(`${file}: invalid Cargo lockfile`, { cause: error });
  }
}

function packageVersion(
  manifests: Manifests,
  file: string,
): string | undefined {
  const version = manifests.get(file)?.package?.version;
  if (version === undefined || typeof version === "string") return version;
  const root = workspaceRoot(manifests, file);
  return root === undefined
    ? undefined
    : manifests.get(root)?.workspace?.package?.version;
}

/** A lock has no path for local packages. Never guess between namesakes. */
function localPackage(
  manifests: Manifests,
  file: string,
  packages: readonly LockedPackage[],
): LockedPackage | undefined {
  const pkg = manifests.get(file)?.package;
  if (pkg?.name === undefined) return undefined;
  for (const [otherFile, manifest] of manifests) {
    if (otherFile !== file && manifest.package?.name === pkg.name)
      return undefined;
  }
  const [entry, other] = packages.filter((item) => item.name === pkg.name);
  if (
    entry === undefined ||
    other !== undefined ||
    entry.source !== undefined ||
    entry.version !== packageVersion(manifests, file)
  )
    return undefined;
  return entry;
}

/** A dependency's own dev-dependencies do not follow it into another lock. */
function missingEdges(
  provider: Manifest,
  features: readonly string[],
  locked: LockedPackage,
): string[] {
  const active = new Set(
    features.flatMap((name) => provider.features?.[name] ?? []),
  );
  const names = new Set<string>();
  for (const [alias, dep] of Object.entries(provider.dependencies ?? {})) {
    if (typeof dep === "string") names.add(alias);
    else if (
      dep.workspace !== true &&
      (dep.optional !== true || active.has(`dep:${alias}`))
    )
      names.add(dep.package ?? alias);
  }
  const present = new Set(locked.dependencies?.map((ref) => ref.split(" ")[0]));
  return [...names].filter((name) => !present.has(name));
}

/** Only a root package or an explicit workspace member owns this lock. */
function consumerRoot(manifests: Manifests, file: string): string | undefined {
  const root = workspaceRoot(manifests, file);
  if (root === undefined || root === file) return file;
  const workspace = manifests.get(root)?.workspace;
  if (workspace?.exclude !== undefined) return undefined;
  const members = workspace?.members ?? [];
  return members.some(
    (dir) =>
      path.posix.join(path.posix.dirname(root), dir, "Cargo.toml") === file,
  )
    ? root
    : undefined;
}

/** A target-specific override, patch or optional link is not proof of activation. */
function directLink(
  consumer: Manifest | undefined,
  table: string,
  name: string,
) {
  if (
    table !== "dependencies" &&
    table !== "build-dependencies" &&
    table !== "dev-dependencies"
  )
    return;
  const edge = consumer?.[table]?.[name];
  if (
    typeof edge !== "object" ||
    edge.path === undefined ||
    edge.optional === true
  )
    return;
  return edge;
}

export function cargoPathLockErrors(
  manifests: Manifests,
  locks: ReadonlyMap<string, string>,
): string[] {
  const parsed = new Map(
    [...locks].map(([file, text]) => [file, parseLock(file, text)]),
  );
  const errors = new Set<string>();
  for (const { manifest, table, name, target } of cargoPathDependencies(
    manifests,
  )) {
    const edge = directLink(manifests.get(manifest), table, name);
    const provider = manifests.get(target);
    if (edge === undefined || provider === undefined) continue;
    const root = consumerRoot(manifests, manifest);
    if (root === undefined) continue;
    const dir = path.posix.dirname(root);
    const file = path.posix.join(dir, "Cargo.lock");
    const packages = parsed.get(file);
    if (packages === undefined) continue;
    const from = localPackage(manifests, manifest, packages);
    const to = localPackage(manifests, target, packages);
    if (
      from === undefined ||
      to === undefined ||
      (edge.package ?? name) !== to.name
    )
      continue;
    if (
      from.dependencies?.some(
        (ref) => ref === to.name || ref === `${to.name} ${to.version}`,
      ) !== true
    )
      continue;

    for (const dep of missingEdges(provider, edge.features ?? [], to)) {
      errors.add(
        `${file}: ${from.name} uses ${to.name}, whose locked dependencies are missing ${dep}.`,
      );
    }
  }
  return [...errors].toSorted();
}
