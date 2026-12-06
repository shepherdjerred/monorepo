import { z } from "zod";
import type { WorkspaceGraph } from "./workspaces.ts";

const KNOWN_LOCK_KEYS = new Set([
  "lockfileVersion",
  "configVersion",
  "workspaces",
  "packages",
  "patchedDependencies",
  "overrides",
  "catalog",
  "catalogs",
  "trustedDependencies",
]);

const WORKSPACE_DEP_FIELDS = [
  { field: "peerDependencies", required: false },
  { field: "optionalDependencies", required: false },
  { field: "devDependencies", required: true },
  { field: "dependencies", required: true },
] as const;

const PACKAGE_DEP_FIELDS = [
  { field: "dependencies", required: true },
  { field: "peerDependencies", required: false },
  { field: "optionalDependencies", required: false },
] as const;

const UnknownRecordSchema = z.record(z.string(), z.unknown());

type DepSpec = { readonly spec: string; readonly required: boolean };

type ParsedWorkspace = {
  readonly name: string;
  readonly deps: Readonly<Record<string, DepSpec>>;
};

type ParsedPackage = {
  readonly id: string;
  readonly integrity: string;
  readonly meta: Readonly<Record<string, unknown>>;
};

export type ParsedBunLock = {
  readonly workspaces: ReadonlyMap<string, ParsedWorkspace>;
  readonly workspaceDirByName: ReadonlyMap<string, string>;
  readonly packages: ReadonlyMap<string, ParsedPackage>;
  readonly catalog: Readonly<Record<string, string>>;
  readonly catalogs: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly sentinel: string;
};

function asRecord(value: unknown): Record<string, unknown> | null {
  const parsed = UnknownRecordSchema.safeParse(value);
  return parsed.success ? parsed.data : null;
}

function readStringRecord(
  raw: Record<string, unknown>,
  field: string,
): Record<string, string> {
  const value = raw[field];
  if (value === undefined) return {};
  const record = asRecord(value);
  if (record === null) {
    throw new TypeError(`bun.lock ${field} must be an object`);
  }
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (typeof entry !== "string") {
      throw new TypeError(`bun.lock ${field}.${key} must be a string`);
    }
    result[key] = entry;
  }
  return result;
}

function readNamedCatalogs(
  raw: Record<string, unknown>,
): Record<string, Record<string, string>> {
  const value = raw["catalogs"];
  if (value === undefined) return {};
  const record = asRecord(value);
  if (record === null) {
    throw new TypeError("bun.lock catalogs must be an object");
  }
  const result: Record<string, Record<string, string>> = {};
  for (const [group, entries] of Object.entries(record)) {
    const groupRecord = asRecord(entries);
    if (groupRecord === null) {
      throw new TypeError(`bun.lock catalogs.${group} must be an object`);
    }
    const mapped: Record<string, string> = {};
    for (const [name, spec] of Object.entries(groupRecord)) {
      if (typeof spec !== "string") {
        throw new TypeError(
          `bun.lock catalogs.${group}.${name} must be a string`,
        );
      }
      mapped[name] = spec;
    }
    result[group] = mapped;
  }
  return result;
}

function resolveCatalogSpec(
  depName: string,
  spec: string,
  catalog: Readonly<Record<string, string>>,
  catalogs: Readonly<Record<string, Readonly<Record<string, string>>>>,
): string {
  if (spec === "catalog:") {
    return catalog[depName] ?? spec;
  }
  if (spec.startsWith("catalog:")) {
    const group = spec.slice("catalog:".length);
    return catalogs[group]?.[depName] ?? spec;
  }
  return spec;
}

function parseWorkspaces(raw: Record<string, unknown>): {
  workspaces: Map<string, ParsedWorkspace>;
  workspaceDirByName: Map<string, string>;
} {
  const workspaces = new Map<string, ParsedWorkspace>();
  const workspaceDirByName = new Map<string, string>();
  for (const [dir, entry] of Object.entries(raw)) {
    const record = asRecord(entry);
    if (record === null) {
      throw new TypeError(`bun.lock workspace "${dir}" must be an object`);
    }
    const name = record["name"];
    if (typeof name !== "string") {
      throw new TypeError(
        `bun.lock workspace "${dir}" must have a string name`,
      );
    }
    const deps: Record<string, DepSpec> = {};
    for (const { field, required } of WORKSPACE_DEP_FIELDS) {
      for (const [depName, spec] of Object.entries(
        readStringRecord(record, field),
      )) {
        deps[depName] = { spec, required };
      }
    }
    workspaces.set(dir, { name, deps });
    workspaceDirByName.set(name, dir);
  }
  return { workspaces, workspaceDirByName };
}

function parsePackages(
  raw: Record<string, unknown>,
): Map<string, ParsedPackage> {
  const packages = new Map<string, ParsedPackage>();
  for (const [key, entry] of Object.entries(raw)) {
    if (!Array.isArray(entry) || entry.length === 0) {
      throw new TypeError(
        `bun.lock package "${key}" must be a non-empty array`,
      );
    }
    const entries: unknown[] = entry;
    const id = entries[0];
    if (typeof id !== "string") {
      throw new TypeError(`bun.lock package "${key}" id must be a string`);
    }
    let meta: Record<string, unknown> = {};
    for (const item of entries) {
      const parsed = asRecord(item);
      if (parsed !== null) {
        meta = parsed;
        break;
      }
    }
    const last = entries.at(-1);
    const integrity =
      typeof last === "string" && last.startsWith("sha") ? last : "";
    packages.set(key, { id, integrity, meta });
  }
  return packages;
}

export function parseBunLock(text: string): ParsedBunLock {
  const raw = asRecord(Bun.JSONC.parse(text));
  if (raw === null) {
    throw new Error("bun.lock root must be an object");
  }
  for (const key of Object.keys(raw)) {
    if (!KNOWN_LOCK_KEYS.has(key)) {
      throw new Error(`bun.lock contains unknown top-level key "${key}"`);
    }
  }
  const workspacesRaw = asRecord(raw["workspaces"]);
  const packagesRaw = asRecord(raw["packages"]);
  if (workspacesRaw === null || packagesRaw === null) {
    throw new Error("bun.lock workspaces and packages must be objects");
  }
  const { workspaces, workspaceDirByName } = parseWorkspaces(workspacesRaw);
  const packages = parsePackages(packagesRaw);
  const catalog = readStringRecord(raw, "catalog");
  const catalogs = readNamedCatalogs(raw);
  const sentinel = JSON.stringify([
    raw["lockfileVersion"] ?? null,
    raw["configVersion"] ?? null,
    raw["overrides"] ?? null,
    raw["patchedDependencies"] ?? null,
    raw["trustedDependencies"] ?? null,
  ]);
  return {
    workspaces,
    workspaceDirByName,
    packages,
    catalog,
    catalogs,
    sentinel,
  };
}

function splitScopedPackagePath(key: string): string[] {
  const parts = key.split("/");
  const segments: string[] = [];
  for (let index = 0; index < parts.length; index += 1) {
    const part = parts[index] ?? "";
    if (part.startsWith("@")) {
      segments.push(`${part}/${parts[index + 1] ?? ""}`);
      index += 1;
    } else {
      segments.push(part);
    }
  }
  return segments;
}

function lookupNestedPackage(
  depName: string,
  parentKey: string,
  packages: ReadonlyMap<string, ParsedPackage>,
): string | null {
  const segments = parentKey === "" ? [] : splitScopedPackagePath(parentKey);
  for (let depth = segments.length; depth > 0; depth -= 1) {
    const candidate = `${segments.slice(0, depth).join("/")}/${depName}`;
    if (packages.has(candidate)) {
      return candidate;
    }
  }
  return packages.has(depName) ? depName : null;
}

type WalkItem = {
  readonly name: string;
  readonly parentKey: string;
  readonly required: boolean;
};

type WorkspaceSeedState = {
  readonly lock: ParsedBunLock;
  readonly lines: Set<string>;
  readonly visitedDirs: Set<string>;
  readonly dirQueue: string[];
  readonly pkgQueue: WalkItem[];
};

function enqueueWorkspaceDeps(
  dir: string,
  workspace: ParsedWorkspace,
  state: WorkspaceSeedState,
): void {
  const { lock, lines, visitedDirs, dirQueue, pkgQueue } = state;
  for (const [depName, { spec, required }] of Object.entries(workspace.deps)) {
    const resolvedSpec = resolveCatalogSpec(
      depName,
      spec,
      lock.catalog,
      lock.catalogs,
    );
    lines.add(`ws:${dir}:${depName}@${resolvedSpec}`);
    if (spec.startsWith("workspace:")) {
      const depDir = lock.workspaceDirByName.get(depName);
      if (depDir !== undefined && !visitedDirs.has(depDir)) {
        dirQueue.push(depDir);
      }
    } else {
      pkgQueue.push({ name: depName, parentKey: workspace.name, required });
    }
  }
}

function seedWorkspacePackages(
  workspaceDir: string,
  lock: ParsedBunLock,
  lines: Set<string>,
): WalkItem[] | null {
  const state: WorkspaceSeedState = {
    lock,
    lines,
    visitedDirs: new Set<string>(),
    dirQueue: [workspaceDir],
    pkgQueue: [],
  };
  while (state.dirQueue.length > 0) {
    const dir = state.dirQueue.pop();
    if (dir === undefined || state.visitedDirs.has(dir)) continue;
    const workspace = lock.workspaces.get(dir);
    if (workspace === undefined) return null;
    state.visitedDirs.add(dir);
    enqueueWorkspaceDeps(dir, workspace, state);
  }
  return state.pkgQueue;
}

type PackageWalkState = {
  readonly lock: ParsedBunLock;
  readonly seenPackages: Set<string>;
  readonly pkgQueue: WalkItem[];
  readonly lines: Set<string>;
};

function visitPackageItem(next: WalkItem, state: PackageWalkState): void {
  const { lock, seenPackages, pkgQueue, lines } = state;
  const key = lookupNestedPackage(next.name, next.parentKey, lock.packages);
  if (key === null) {
    if (next.required) {
      throw new Error(
        `bun.lock has no resolution for ${next.name} under ${next.parentKey}`,
      );
    }
    return;
  }
  if (seenPackages.has(key)) return;
  seenPackages.add(key);
  const entry = lock.packages.get(key);
  if (entry === undefined) {
    throw new Error(`bun.lock missing package entry for ${key}`);
  }
  lines.add(`pkg:${key}=${entry.id}#${entry.integrity}`);
  if (entry.id.includes("@workspace:")) return;
  for (const { field, required } of PACKAGE_DEP_FIELDS) {
    for (const depName of Object.keys(readStringRecord(entry.meta, field))) {
      pkgQueue.push({ name: depName, parentKey: key, required });
    }
  }
}

/**
 * Compute a deterministic fingerprint of every resolved dependency reachable
 * from `workspaceDir` (including transitive `workspace:*` dependencies inside
 * the lockfile). Returns `null` when `workspaceDir` is absent from `lock`.
 */
export function workspaceClosureFingerprint(
  workspaceDir: string,
  lock: ParsedBunLock,
): string | null {
  if (!lock.workspaces.has(workspaceDir)) return null;
  const lines = new Set<string>();
  const pkgQueue = seedWorkspacePackages(workspaceDir, lock, lines);
  if (pkgQueue === null) return null;
  const state: PackageWalkState = {
    lock,
    seenPackages: new Set<string>(),
    pkgQueue,
    lines,
  };
  while (pkgQueue.length > 0) {
    const next = pkgQueue.pop();
    if (next === undefined) break;
    visitPackageItem(next, state);
  }
  return [...lines].sort((a, b) => a.localeCompare(b)).join("\n");
}

export function forwardWorkspaceDirs(
  seeds: ReadonlySet<string>,
  graph: WorkspaceGraph,
): string[] {
  const visited = new Set<string>();
  const queue = [...seeds];
  while (queue.length > 0) {
    const current = queue.pop();
    if (current === undefined || visited.has(current)) continue;
    visited.add(current);
    for (const dep of graph.packages.get(current)?.workspaceDependencies ??
      []) {
      if (!visited.has(dep)) queue.push(dep);
    }
  }
  const dirs: string[] = [];
  for (const name of visited) {
    const dir = graph.packages.get(name)?.dir;
    if (dir !== undefined) dirs.push(dir);
  }
  return dirs.sort((a, b) => a.localeCompare(b));
}

export type LockfileComparisonResult =
  | { readonly kind: "no_lockfile_workspaces" }
  | { readonly kind: "unchanged" }
  | {
      readonly kind: "changed";
      readonly changedDirs: readonly string[];
      readonly sentinelChanged: boolean;
    };

export function compareBunLockClosures(options: {
  readonly baseText: string;
  readonly headText: string;
  readonly workspaceDirs: readonly string[];
}): LockfileComparisonResult {
  const baseLock = parseBunLock(options.baseText);
  const headLock = parseBunLock(options.headText);
  const trackedDirs = options.workspaceDirs.filter(
    (dir) => baseLock.workspaces.has(dir) || headLock.workspaces.has(dir),
  );
  if (trackedDirs.length === 0) {
    return { kind: "no_lockfile_workspaces" };
  }
  if (baseLock.sentinel !== headLock.sentinel) {
    return {
      kind: "changed",
      changedDirs: trackedDirs,
      sentinelChanged: true,
    };
  }
  const checkDirs =
    baseLock.workspaces.has("") || headLock.workspaces.has("")
      ? ["", ...trackedDirs]
      : trackedDirs;
  const changedDirs: string[] = [];
  for (const dir of new Set(checkDirs)) {
    const baseFp = workspaceClosureFingerprint(dir, baseLock);
    const headFp = workspaceClosureFingerprint(dir, headLock);
    if (baseFp === null || headFp === null || baseFp !== headFp) {
      changedDirs.push(dir === "" ? "<root>" : dir);
    }
  }
  if (changedDirs.length > 0) {
    return {
      kind: "changed",
      changedDirs: changedDirs.sort((a, b) => a.localeCompare(b)),
      sentinelChanged: false,
    };
  }
  return { kind: "unchanged" };
}
