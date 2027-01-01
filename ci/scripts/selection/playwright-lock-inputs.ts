import { isDeepStrictEqual } from "node:util";
import {
  closurePackageKeys,
  isRecord,
  parseJsonc,
  parseLockfile,
  WORKSPACE_DEP_FIELDS,
  type Lockfile,
} from "../../../packages/ops-model/src/images/image-selection-lockfile.ts";

// Compare the complete records as well as walking the resolved dependency graph.
// The graph alone omits tuple fields such as the registry URL.
function snapshot(text: string) {
  const raw = parseJsonc(text);
  if (!isRecord(raw)) return null;
  // Bun emits JSON with trailing commas. Require a lossless round trip:
  // duplicate keys, unfamiliar syntax and ambiguous parses keep full coverage.
  const compact = text.replaceAll(
    /("(?:[^"\\]|\\.)*")|[ \t\r\n]+|,(?=\s*[}\]])/gu,
    "$1",
  );
  if (compact.includes('"__proto__"') || JSON.stringify(raw) !== compact)
    return null;
  const { workspaces, packages, ...settings } = raw;
  if (
    (settings["lockfileVersion"] !== 2 && settings["lockfileVersion"] !== 3) ||
    settings["configVersion"] !== 1 ||
    !isRecord(workspaces) ||
    !isRecord(packages)
  )
    return null;
  const lock = parseLockfile(text);
  if (!explicitWorkspaceLinks(lock)) return null;
  return { settings, workspaces, packages, lock };
}

// The browser selector follows named workspace edges from the manifests.
// Refuse implicit links, aliases or a root install with workspace dependencies.
function explicitWorkspaceLinks(lock: Lockfile): boolean {
  if (!lock.workspaces.has("")) return false;
  const names = new Set([...lock.workspaces.values()].map(({ name }) => name));
  if (names.size !== lock.workspaces.size) return false;
  for (const [dir, workspace] of lock.workspaces) {
    for (const [dep, { spec }] of Object.entries(workspace.deps)) {
      const link = spec.startsWith("workspace:");
      if (link !== names.has(dep)) return false;
      if (link && (dir === "" || spec !== "workspace:*")) return false;
    }
  }
  return true;
}

function changedRecords(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
) {
  const keys = Object.keys(before);
  if (
    keys.length !== Object.keys(after).length ||
    keys.some((key) => !Object.hasOwn(after, key))
  )
    return null;
  return keys.filter((key) => !isDeepStrictEqual(before[key], after[key]));
}

function workspaceMetadata(entry: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(entry).filter(
      ([key]) => !WORKSPACE_DEP_FIELDS.some(({ field }) => field === key),
    ),
  );
}

function sameWorkspace(before: unknown, after: unknown): boolean {
  if (!isRecord(before) || !isRecord(after)) return false;
  return isDeepStrictEqual(workspaceMetadata(before), workspaceMetadata(after));
}

function registryResolution(value: unknown): boolean {
  if (!Array.isArray(value) || value.length !== 4) return false;
  const tuple: readonly unknown[] = value;
  const [id, url, meta, integrity] = tuple;
  return (
    typeof id === "string" &&
    /@\d+\.\d+\.\d+$/u.test(id) &&
    url === "" &&
    isRecord(meta) &&
    typeof integrity === "string" &&
    /^sha512-[A-Za-z0-9+/]{86}==$/u.test(integrity)
  );
}

function privateToWorkspace(
  input: { lock: Lockfile; packages: Record<string, unknown> },
  dir: string,
  changed: readonly string[],
): boolean {
  const { lock, packages } = input;
  // Include optional peers. A peer that is present in another workspace's
  // resolution is enough to rule out a private update.
  const others = [...lock.workspaces.keys()].filter((key) => key !== dir);
  const own = closurePackageKeys([dir], lock, true);
  const shared = closurePackageKeys(others, lock, true);
  return (
    own !== null &&
    shared !== null &&
    changed.every(
      (key) =>
        own.has(key) && !shared.has(key) && registryResolution(packages[key]),
    )
  );
}

/**
 * A changed manifest is already an input of its own browser targets and all
 * their workspace consumers. Only let that manifest stand in for bun.lock
 * when every changed resolution belongs solely to it on BOTH revisions.
 * New or removed resolution keys can change shadowing, so keep all targets.
 */
export function privateLockOwner(before: string, after: string) {
  const prev = snapshot(before);
  const next = snapshot(after);
  if (!prev || !next || !isDeepStrictEqual(prev.settings, next.settings))
    return null;

  const owners = changedRecords(prev.workspaces, next.workspaces);
  const dir = owners?.[0];
  if (
    dir === undefined ||
    owners?.length !== 1 ||
    !dir.startsWith("packages/") ||
    !sameWorkspace(prev.workspaces[dir], next.workspaces[dir])
  )
    return null;

  const changed = changedRecords(prev.packages, next.packages);
  if (
    changed === null ||
    !privateToWorkspace(prev, dir, changed) ||
    !privateToWorkspace(next, dir, changed)
  )
    return null;

  const owner = next.lock.workspaces.get(dir);
  return owner === undefined ? null : { dir, name: owner.name };
}
