/**
 * Project the root install inputs (`package.json` and `bun.lock`) onto one
 * image's workspace closure.
 *
 * Every application image installs a filtered workspace from the frozen
 * lockfile. Copying the full root files keyed that install on every
 * dependency in the monorepo, so a lockfile edit for any package reran every
 * image's install. The projection keeps only what the closure's install
 * reads: the closure's workspace entries, the packages they reach (optional
 * peers included), and the overrides and patches that apply to those
 * packages. Kept entries are copied verbatim and printed in Bun's own
 * lockfile layout: `printLockfile` reproduces a parsed `bun.lock` byte for
 * byte.
 *
 * The full lockfile links an optional peer whenever any workspace installs
 * it, but Bun drops a lockfile entry that no workspace requires. The
 * projection therefore adds a generated anchor workspace
 * (OPTIONAL_PEER_ANCHOR_DIR) that requires each package the closure reaches
 * only through an optional peer, at its full-lockfile version. It is derived
 * from bun.lock on every build, never hand-kept.
 *
 * `--frozen-lockfile` acceptance proves only that the projection is
 * sufficient. Exactness is check-install-projection.ts `drift`: it compares
 * each image's install against the full lockfile and fails on any difference.
 *
 * Like the selector modules it reuses, this is dependency-free: the image
 * `manifests` stage runs it before any install.
 */

import {
  closurePackageKeys,
  isRecord,
  parseJsonc,
  parseLockfile,
} from "../../../../packages/ops-model/src/images/image-selection-lockfile.ts";

export type InstallProjection = {
  /** The projected root `package.json`. */
  readonly manifest: string;
  /** Install-time package.json contents keyed by workspace directory. */
  readonly workspaceManifests: ReadonlyMap<string, string>;
  /**
   * The optional-peer anchor workspace's `package.json`, written to
   * OPTIONAL_PEER_ANCHOR_DIR, or undefined when the closure has no optional
   * peer the full install links.
   */
  readonly anchorManifest: string | undefined;
  /** The projected `bun.lock`. */
  readonly lockfile: string;
  /** Root-relative patch files the projected manifest references. */
  readonly patches: readonly string[];
};

// Top-level bun.lock keys the projection understands. A new key means the
// lockfile format moved; fail loudly rather than guess what it scopes.
const LOCKFILE_KEYS = new Set([
  "lockfileVersion",
  "configVersion",
  "workspaces",
  "trustedDependencies",
  "patchedDependencies",
  "overrides",
  "catalog",
  "catalogs",
  "packages",
]);

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

// An install hook can invoke arbitrary helpers, even in another workspace.
const INSTALL_LIFECYCLE_SCRIPTS = new Set([
  "preinstall",
  "install",
  "postinstall",
  "preprepare",
  "prepare",
  "postprepare",
]);

// Bun prints a package's multi-value platform constraints with padding and a
// trailing comma (`[ "linux", "win32", ]`), unlike its other inline arrays.
const PLATFORM_KEYS = new Set(["os", "cpu", "libc"]);

function record(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new TypeError(`${label} must be an object`);
  return value;
}

/** Validate every manifest before a hook in any one of them can short-circuit selection. */
function parseManifest(text: string, label: string): Record<string, unknown> {
  const manifest = record(JSON.parse(text), label);
  if (manifest["scripts"] === undefined) return manifest;
  const scripts = record(manifest["scripts"], `${label} scripts`);
  for (const [name, command] of Object.entries(scripts)) {
    if (typeof command !== "string")
      throw new TypeError(`${label} script ${name} must be a string`);
  }
  return manifest;
}

function hasInstallHook(manifest: Record<string, unknown>): boolean {
  const scripts = manifest["scripts"];
  return (
    isRecord(scripts) &&
    Object.keys(scripts).some((name) => INSTALL_LIFECYCLE_SCRIPTS.has(name))
  );
}

function packageId(value: unknown, key: string): string {
  if (!Array.isArray(value) || typeof value[0] !== "string") {
    throw new TypeError(`lockfile package ${key} has an unexpected shape`);
  }
  return value[0];
}

/** The package name at the end of a (possibly nested) lockfile key. */
function keyName(key: string): string {
  const scoped = /(@[^/]+\/[^/]+)$/.exec(key);
  return scoped?.[1] ?? key.slice(key.lastIndexOf("/") + 1);
}

/** The registry name of a resolved `name@version` id. */
function idName(id: string): string {
  return id.slice(0, id.lastIndexOf("@"));
}

function pick(
  source: Record<string, unknown>,
  keep: (key: string) => boolean,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(source).filter(([key]) => keep(key)),
  );
}

/** Copy `source` in order, replacing keys or (for undefined) dropping them. */
function withKeys(
  source: Record<string, unknown>,
  replacements: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(source)) {
    const next = key in replacements ? replacements[key] : value;
    if (next !== undefined) result[key] = next;
  }
  return result;
}

/** A pruned map, or undefined (drop the key) once nothing in it applies. */
function prunedMap(
  value: unknown,
  label: string,
  keep: (key: string) => boolean,
): Record<string, unknown> | undefined {
  if (value === undefined) return undefined;
  const kept = pick(record(value, label), keep);
  return Object.keys(kept).length === 0 ? undefined : kept;
}

const withoutDependencies = Object.fromEntries(
  DEPENDENCY_FIELDS.map((field) => [field, undefined]),
);

function inline(value: unknown, key = ""): string {
  if (typeof value === "string") return JSON.stringify(value);
  if (typeof value === "boolean" || typeof value === "number") {
    return String(value);
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => inline(item));
    return PLATFORM_KEYS.has(key)
      ? `[ ${items.map((item) => `${item}, `).join("")}]`
      : `[${items.join(", ")}]`;
  }
  const entries = Object.entries(record(value, "lockfile value"));
  if (entries.length === 0) return "{}";
  const members = entries.map(
    ([name, item]) => `${JSON.stringify(name)}: ${inline(item, name)}`,
  );
  return `{ ${members.join(", ")} }`;
}

function block(value: unknown, indent: string): string {
  const inner = `${indent}  `;
  if (Array.isArray(value)) {
    if (value.length === 0) return "[]";
    const items = value.map((item) => `${inner}${block(item, inner)},\n`);
    return `[\n${items.join("")}${indent}]`;
  }
  if (!isRecord(value)) return inline(value);
  const members = Object.entries(value).map(
    ([key, item]) => `${inner}${JSON.stringify(key)}: ${block(item, inner)},\n`,
  );
  return `{\n${members.join("")}${indent}}`;
}

/** Print a lockfile object in the layout `bun install` writes. */
export function printLockfile(lock: Record<string, unknown>): string {
  const members = Object.entries(lock).map(([key, value]) => {
    if (key !== "packages") {
      return `  ${JSON.stringify(key)}: ${block(value, "  ")}`;
    }
    const entries = Object.entries(record(value, "lockfile packages")).map(
      ([name, entry]) => `    ${JSON.stringify(name)}: ${inline(entry)}`,
    );
    return `  "packages": {\n${entries.join(",\n\n")},\n  }`;
  });
  return `{\n${members.join(",\n")}\n}\n`;
}

/**
 * The workspace that anchors the closure's optional peers. The full lockfile
 * links an optional peer whenever any workspace installs that package, so a
 * filtered full install carries it; Bun prunes a lockfile entry that no
 * workspace reaches through a required edge, so the projection needs a
 * workspace that requires each such peer at the full lockfile's version.
 * Filtered installs never select it.
 */
export const OPTIONAL_PEER_ANCHOR_DIR = "projection-optional-peers";

function reachedKeys(
  lockfile: string,
  dirs: ReadonlySet<string>,
  optionalPeers: boolean,
): Set<string> {
  const reached = closurePackageKeys(
    [...dirs],
    parseLockfile(lockfile),
    optionalPeers,
  );
  if (reached === null) {
    throw new Error("a closure workspace is missing from bun.lock");
  }
  return reached;
}

/**
 * The anchor's dependencies: every top-level package the closure reaches only
 * through an optional peer, pinned to its full-lockfile version. A peer-only
 * package under a nested key cannot be anchored, so it fails loudly.
 */
function optionalPeerAnchor(
  lockfile: string,
  packages: Record<string, unknown>,
  dirs: ReadonlySet<string>,
): Record<string, string> {
  const required = reachedKeys(lockfile, dirs, false);
  const anchored = new Map<string, string>();
  const nested: string[] = [];
  for (const key of reachedKeys(lockfile, dirs, true)) {
    if (required.has(key)) continue;
    const id = packageId(packages[key], key);
    if (id.includes("@workspace:")) continue;
    if (keyName(key) !== key) {
      nested.push(key);
      continue;
    }
    const version = id.slice(id.lastIndexOf("@") + 1);
    anchored.set(key, idName(id) === key ? version : `npm:${id}`);
  }
  // A nested key is fine when an anchored peer requires it.
  const anchoredReach = anchoredClosure(lockfile, anchored);
  const unanchored = nested.filter((key) => !anchoredReach.has(key));
  if (unanchored.length > 0) {
    throw new Error(
      `optional peers resolve only to nested lockfile keys: ${unanchored.join(", ")}`,
    );
  }
  return Object.fromEntries(
    [...anchored].sort(([left], [right]) => left.localeCompare(right)),
  );
}

/** Every key the anchored packages reach through required edges. */
function anchoredClosure(
  lockfile: string,
  anchored: ReadonlyMap<string, string>,
): Set<string> {
  const raw = record(parseJsonc(lockfile), "bun.lock");
  const workspaces = record(raw["workspaces"], "lockfile workspaces");
  const probe = printLockfile(
    withKeys(raw, {
      workspaces: {
        ...workspaces,
        [OPTIONAL_PEER_ANCHOR_DIR]: {
          name: OPTIONAL_PEER_ANCHOR_DIR,
          dependencies: Object.fromEntries(anchored),
        },
      },
    }),
  );
  return reachedKeys(probe, new Set([OPTIONAL_PEER_ANCHOR_DIR]), false);
}

/** Insert `entry` at its sorted position among `source`'s keys. */
function withSortedKey(
  source: Record<string, unknown>,
  key: string,
  entry: unknown,
): Record<string, unknown> {
  const entries = Object.entries(source);
  const at = entries.findIndex(([existing]) => existing.localeCompare(key) > 0);
  entries.splice(at === -1 ? entries.length : at, 0, [key, entry]);
  return Object.fromEntries(entries);
}

function withAnchorWorkspace(
  workspaces: Record<string, unknown>,
  anchor: Record<string, string> | undefined,
): Record<string, unknown> {
  if (anchor === undefined) return workspaces;
  return withSortedKey(workspaces, OPTIONAL_PEER_ANCHOR_DIR, {
    name: OPTIONAL_PEER_ANCHOR_DIR,
    dependencies: anchor,
  });
}

function withAnchorPackage(
  packages: Record<string, unknown>,
  anchored: boolean,
): Record<string, unknown> {
  if (!anchored) return packages;
  return withSortedKey(packages, OPTIONAL_PEER_ANCHOR_DIR, [
    `${OPTIONAL_PEER_ANCHOR_DIR}@workspace:${OPTIONAL_PEER_ANCHOR_DIR}`,
  ]);
}

/** The lockfile package keys a projection onto `dirs` keeps. */
function keptPackageKeys(
  lockfile: string,
  packages: Record<string, unknown>,
  dirs: ReadonlySet<string>,
): Set<string> {
  // Optional peers too: the full install links them (see the anchor above).
  const reached = reachedKeys(lockfile, dirs, true);
  const keep = new Set<string>();
  for (const [key, value] of Object.entries(packages)) {
    const workspace = /@workspace:(.+)$/.exec(packageId(value, key))?.[1];
    // A workspace is kept only when it belongs to the closure; a registry
    // package's peer link to another workspace is skipped, as Bun skips it
    // when that workspace is absent from disk.
    if (workspace === undefined ? reached.has(key) : dirs.has(workspace)) {
      keep.add(key);
    }
  }
  return keep;
}

/**
 * Project the root manifest and lockfile onto the given workspace dirs (no
 * trailing slash, as `bun.lock` keys them). The root workspace's own
 * dependencies are repository tooling a filtered install never links, so the
 * projection drops them; callers must not select the root workspace.
 */
export function projectInstallInputs(input: {
  readonly rootManifest: string;
  readonly lockfile: string;
  readonly workspaceManifests: ReadonlyMap<string, string>;
}): InstallProjection {
  const raw = record(parseJsonc(input.lockfile), "bun.lock");
  for (const key of Object.keys(raw)) {
    if (!LOCKFILE_KEYS.has(key)) {
      throw new Error(`unknown lockfile key: ${key}`);
    }
  }
  const workspaces = record(raw["workspaces"], "lockfile workspaces");
  const packages = record(raw["packages"], "lockfile packages");
  const dirs = new Set(input.workspaceManifests.keys());
  for (const dir of dirs) {
    if (dir === "" || !(dir in workspaces)) {
      throw new Error(`not an installable lockfile workspace: ${dir}`);
    }
  }

  const keep = keptPackageKeys(input.lockfile, packages, dirs);
  const anchor = optionalPeerAnchor(input.lockfile, packages, dirs);
  const anchored = Object.keys(anchor).length > 0;
  const keptPackages = withAnchorPackage(
    pick(packages, (key) => keep.has(key)),
    anchored,
  );
  const ids = new Set(
    Object.entries(keptPackages).map(([key, value]) => packageId(value, key)),
  );
  // Overrides name a dependency; keep one when its name is installed under
  // either its key (an alias) or its registry name.
  const names = new Set([
    ...[...keep].map((key) => keyName(key)),
    ...[...ids].map((id) => idName(id)),
  ]);
  // Bun v3 also keys overrides by name@range. Keep each matching package's
  // rules in both inputs, including those for scoped package names.
  const keepOverride = (name: string): boolean =>
    names.has(name) || (name.lastIndexOf("@") > 0 && names.has(idName(name)));
  // Patches are keyed by the exact `name@version` they apply to.
  const keepPatch = (key: string): boolean => ids.has(key);

  const lockfile = printLockfile(
    withKeys(raw, {
      workspaces: {
        "": withKeys(
          record(workspaces[""], "lockfile root workspace"),
          withoutDependencies,
        ),
        ...withAnchorWorkspace(
          pick(workspaces, (dir) => dirs.has(dir)),
          anchored ? anchor : undefined,
        ),
      },
      overrides: prunedMap(raw["overrides"], "overrides", keepOverride),
      patchedDependencies: prunedMap(
        raw["patchedDependencies"],
        "patchedDependencies",
        keepPatch,
      ),
      packages: keptPackages,
    }),
  );

  const root = parseManifest(input.rootManifest, "root package.json");
  const manifests = new Map(
    [...input.workspaceManifests].map(([dir, text]) => [
      dir,
      parseManifest(text, `${dir}/package.json`),
    ]),
  );
  const keepScripts =
    hasInstallHook(root) ||
    [...manifests.values()].some((manifest) => hasInstallHook(manifest));
  const workspaceManifests = keepScripts
    ? input.workspaceManifests
    : new Map(
        [...manifests].map(([dir, manifest]) => [
          dir,
          JSON.stringify(pick(manifest, (key) => key !== "scripts")),
        ]),
      );
  const declared = root["workspaces"];
  if (!Array.isArray(declared)) {
    throw new TypeError("root package.json workspaces must be an array");
  }
  const patchedDependencies = prunedMap(
    root["patchedDependencies"],
    "root patchedDependencies",
    keepPatch,
  );
  const manifest = withKeys(root, {
    ...withoutDependencies,
    scripts: keepScripts ? root["scripts"] : undefined,
    workspaces: [
      ...declared.flatMap((dir: unknown) =>
        typeof dir === "string" && dirs.has(dir) ? [dir] : [],
      ),
      ...(anchored ? [OPTIONAL_PEER_ANCHOR_DIR] : []),
    ],
    overrides: prunedMap(root["overrides"], "root overrides", keepOverride),
    patchedDependencies,
  });
  const patches = Object.values(patchedDependencies ?? {}).map((file) => {
    if (typeof file !== "string") {
      throw new TypeError("patchedDependencies values must be paths");
    }
    return file;
  });
  return {
    manifest: `${JSON.stringify(manifest, null, 2)}\n`,
    workspaceManifests,
    anchorManifest: anchored
      ? `${JSON.stringify({ name: OPTIONAL_PEER_ANCHOR_DIR, private: true, dependencies: anchor }, null, 2)}\n`
      : undefined,
    lockfile,
    patches: patches.sort(),
  };
}
