/**
 * Compare two isolated-linker installs of the same image: the install from
 * the full root lockfile and the install from its closure projection
 * (install-projection.ts).
 *
 * The projection must install exactly what the full lockfile installs. Any
 * difference fails: a package id only one side installs, or a package or
 * workspace that links a dependency (required or optional peer) to a
 * different package. An optional peer the full install links because another
 * workspace installs it is kept by the projection's generated optional-peer
 * anchor workspace, so a change there is a bug in the anchor, not an expected
 * difference.
 */

export type StoreEntry = {
  /** Resolved `name@version`. */
  readonly id: string;
  /** Dependency name -> linked store entry (or `workspace:<path>`). */
  readonly links: ReadonlyMap<string, string>;
};

export type InstallSnapshot = {
  /** Store entry directory name (`name@version[+peer-hash]`) -> entry. */
  readonly entries: ReadonlyMap<string, StoreEntry>;
  /** Installed workspace dir -> its dependency links. */
  readonly roots: ReadonlyMap<string, ReadonlyMap<string, string>>;
};

export type DriftReport = {
  /** Package ids the full install has and the projection does not. */
  readonly removed: readonly string[];
  /** Package ids the projection installs and the full install does not. */
  readonly added: readonly string[];
  /** Every difference, as a failure message; empty when the installs match. */
  readonly violations: readonly string[];
};

/** `@scope+name@1.2.3+<peer hash>` -> `@scope/name@1.2.3`. */
export function storeEntryId(entry: string): string {
  const bare = entry.replace(/\+[0-9a-f]{16}$/, "");
  const at = bare.lastIndexOf("@");
  if (at <= 0) throw new Error(`not an isolated store entry: ${entry}`);
  return `${bare.slice(0, at).replace("+", "/")}@${bare.slice(at + 1)}`;
}

function targetId(snapshot: InstallSnapshot, target: string): string {
  return target.startsWith("workspace:")
    ? target
    : (snapshot.entries.get(target)?.id ?? `missing:${target}`);
}

/**
 * Per package id: dependency name -> the ids it links. One id can have several
 * store entries (one per peer resolution), so their links are merged.
 */
function linksById(
  snapshot: InstallSnapshot,
): Map<string, Map<string, Set<string>>> {
  const result = new Map<string, Map<string, Set<string>>>();
  for (const node of snapshot.entries.values()) {
    const links = result.get(node.id) ?? new Map<string, Set<string>>();
    for (const [dependency, target] of node.links) {
      const ids = links.get(dependency) ?? new Set<string>();
      ids.add(targetId(snapshot, target));
      links.set(dependency, ids);
    }
    result.set(node.id, links);
  }
  return result;
}

const sameSet = (left: ReadonlySet<string>, right: ReadonlySet<string>) =>
  left.size === right.size && [...left].every((item) => right.has(item));

const listed = (ids: ReadonlySet<string>) =>
  [...ids].sort().join(",") || "nothing";

/** `<owner> links <name> to ...` for each name whose linked ids differ. */
function linkViolations(
  owner: string,
  full: ReadonlyMap<string, ReadonlySet<string>>,
  projected: ReadonlyMap<string, ReadonlySet<string>>,
): string[] {
  const names = [...new Set([...full.keys(), ...projected.keys()])].sort();
  return names.flatMap((name) => {
    const was = new Set(full.get(name));
    const now = new Set(projected.get(name));
    return sameSet(was, now)
      ? []
      : [
          `${owner} links ${name} to ${listed(now)} (full lockfile: ${listed(was)})`,
        ];
  });
}

/** A workspace's links as single-id sets, comparable with linkViolations. */
function rootLinks(
  snapshot: InstallSnapshot,
  links: ReadonlyMap<string, string> | undefined,
): Map<string, Set<string>> {
  return new Map(
    [...(links ?? new Map<string, string>())].map(([name, target]) => [
      name,
      new Set([targetId(snapshot, target)]),
    ]),
  );
}

export function compareInstalls(
  full: InstallSnapshot,
  projected: InstallSnapshot,
): DriftReport {
  const fullLinks = linksById(full);
  const projectedLinks = linksById(projected);
  const removed = [...fullLinks.keys()]
    .filter((id) => !projectedLinks.has(id))
    .sort();
  const added = [...projectedLinks.keys()]
    .filter((id) => !fullLinks.has(id))
    .sort();
  const shared = [...projectedLinks.keys()]
    .filter((id) => fullLinks.has(id))
    .sort();
  const dirs = [...new Set([...full.roots.keys(), ...projected.roots.keys()])];
  const violations = [
    ...removed.map((id) => `${id} is installed only by the full lockfile`),
    ...added.map((id) => `${id} is installed only by the projection`),
    ...shared.flatMap((id) =>
      linkViolations(
        id,
        fullLinks.get(id) ?? new Map(),
        projectedLinks.get(id) ?? new Map(),
      ),
    ),
    ...dirs
      .sort()
      .flatMap((dir) =>
        linkViolations(
          dir,
          rootLinks(full, full.roots.get(dir)),
          rootLinks(projected, projected.roots.get(dir)),
        ),
      ),
  ];
  return { removed, added, violations };
}
