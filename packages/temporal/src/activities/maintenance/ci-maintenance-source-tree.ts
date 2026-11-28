import type { Octokit } from "octokit";

type SourceTreeEntry = Awaited<
  ReturnType<Octokit["rest"]["git"]["getTree"]>
>["data"]["tree"][number];

function parentOf(path: string) {
  const slash = path.lastIndexOf("/");
  return slash === -1 ? "" : path.slice(0, slash);
}

/**
 * The entries a recursive `getTree` of the whole `source` commit returns at and
 * under each of `inputs`, with the same repo-relative `path`, `mode`, `type`
 * and `sha`.
 *
 * Main is past GitHub's recursive tree response limit, so this never asks for
 * the whole tree. It lists each distinct ancestor directory of an input once,
 * non-recursively and level by level from the commit's root, then fetches each
 * directory input's own subtree recursively. That is one request per distinct
 * ancestor directory, the root included, plus one per directory input.
 *
 * An input that does not exist at `source` is absent here, as it was from the
 * whole tree, so a fingerprint still reports it missing. A truncated listing
 * fails with its path instead of yielding a partial tree.
 */
export async function sourceTreeEntries(
  github: Octokit,
  repo: { owner: string; repo: string },
  source: string,
  inputs: readonly string[],
): Promise<SourceTreeEntry[]> {
  async function read(treeSha: string, path: string, recursive: boolean) {
    const response = await github.rest.git.getTree({
      ...repo,
      tree_sha: treeSha,
      ...(recursive ? { recursive: "1" } : {}),
    });
    if (response.data.truncated)
      throw new Error(
        `GitHub source tree ${path === "" ? "root" : path} at ${source} was truncated`,
      );
    return response.data.tree.map((entry) => ({
      ...entry,
      path: path === "" ? entry.path : `${path}/${entry.path}`,
    }));
  }

  // Concurrent inputs share each directory's single in-flight listing.
  const directories = new Map<string, Promise<SourceTreeEntry[]>>();
  async function directory(path: string): Promise<SourceTreeEntry[]> {
    const cached = directories.get(path);
    if (cached !== undefined) return await cached;
    const listing = readDirectory(path);
    directories.set(path, listing);
    return await listing;
  }
  async function readDirectory(path: string) {
    if (path === "") return await read(source, "", false);
    const entry = await entryAt(path);
    // The recursive tree has nothing under a blob or a submodule either.
    return entry?.type === "tree" ? await read(entry.sha, path, false) : [];
  }
  async function entryAt(path: string) {
    const parent = await directory(parentOf(path));
    return parent.find((candidate) => candidate.path === path);
  }

  // An input under another input is already in that input's recursive subtree.
  const covering = [...new Set(inputs)].filter(
    (path) => !inputs.some((other) => path.startsWith(`${other}/`)),
  );
  const groups = await Promise.all(
    covering.map(async (path) => {
      const entry = await entryAt(path);
      if (entry === undefined) return [];
      return entry.type === "tree"
        ? [entry, ...(await read(entry.sha, path, true))]
        : [entry];
    }),
  );
  return groups.flat();
}
