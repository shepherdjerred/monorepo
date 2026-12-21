import { createHash } from "node:crypto";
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

const IMAGE_INPUTS = [
  ".mise.toml",
  "mise.lock",
  "ci/ci-image/Dockerfile",
  "ci/ci-playwright/Dockerfile",
];
// A verified main push can predate the verifier bootstrap. Hash absence so the
// next verified source introduces a different fingerprint without blocking
// ordinary maintenance during the transition.
const IMAGE_VERIFIER_INPUTS = [
  "ci/ci-image/image-refresh-verifier.mjs",
  "ci/ci-image/image-refresh-run.mjs",
  "ci/ci-image/image-refresh-run.sh",
  "ci/ci-image/IMAGE_REFRESH_PUBLIC_KEY.pem",
];

function treeFingerprint(
  tree: readonly { path?: string; sha?: string }[],
  inputs: readonly string[],
  label: string,
  hash = createHash("sha256"),
) {
  for (const path of inputs) {
    const sha = tree.find((entry) => entry.path === path)?.sha;
    if (sha === undefined) throw new Error(`Missing ${label} ${path}`);
    hash.update(`${path}\0${sha}\0`);
  }
  return hash.digest("hex");
}

export function imageMaintenanceFingerprint(
  tree: readonly { path?: string; sha?: string }[],
) {
  const hash = createHash("sha256");
  for (const path of IMAGE_VERIFIER_INPUTS) {
    const sha = tree.find((entry) => entry.path === path)?.sha ?? "absent";
    hash.update(`${path}\0${sha}\0`);
  }
  return treeFingerprint(tree, IMAGE_INPUTS, "CI image input", hash);
}

// What a golden workspace's install depends on. Main's source moves on every
// merge, so the day bounds how far workspaces drift from their golden commit
// instead; each workspace still checks out and installs its own commit.
const GOLDEN_INPUTS = [
  "bun.lock",
  "bunfig.toml",
  "package.json",
  "patches",
  ".mise.toml",
  "mise.lock",
  "ci/ci-image/Dockerfile",
];

export function goldenMaintenanceFingerprint(
  tree: readonly { path?: string; sha?: string }[],
  now: Date,
) {
  return treeFingerprint(
    tree,
    GOLDEN_INPUTS,
    "golden workspace input",
    createHash("sha256").update(`${now.toISOString().slice(0, 10)}\0`),
  );
}

// Every path either fingerprint reads. Main's whole recursive tree exceeds
// GitHub's response limit, so candidates read only these entries: five
// `getTree` requests (the root, `ci`, `ci/ci-image` and `ci/ci-playwright`
// listings, and the recursive `patches` subtree).
export const SOURCE_TREE_INPUTS = [
  ...new Set([...IMAGE_INPUTS, ...IMAGE_VERIFIER_INPUTS, ...GOLDEN_INPUTS]),
];
