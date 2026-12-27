import { cp, readdir, rename, rm, stat } from "node:fs/promises";
import nodePath from "node:path";
import { cloneTree } from "./clone-tree.ts";
import { SnapshotSchema, verifyObjects } from "./git.ts";
const { join } = nodePath;

/** No symlinks, config, hooks, credentials, or external object references. */
export async function objectBytes(directory: string): Promise<number> {
  let bytes = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink())
      throw new Error("Source object cache contains a symlink");
    if (entry.name === "alternates" || entry.name === "http-alternates")
      throw new Error("Source object cache contains an external reference");
    if (entry.isDirectory()) bytes += await objectBytes(path);
    else if (entry.isFile()) {
      const info = await stat(path);
      bytes += info.size;
    } else
      throw new Error("Source object cache contains an unexpected file type");
  }
  return bytes;
}

async function shallowLines(path: string): Promise<string[]> {
  const file = Bun.file(path);
  if (!(await file.exists())) return [];
  const text = await file.text();
  return text.split("\n").filter((line) => line !== "");
}

/**
 * Adds a snapshot's shallow boundaries to the workspace's own. A golden clone
 * keeps its commit's objects, whose boundary must stay recorded or integrity
 * checks would read the missing ancestors as damage. Written by rename: the
 * existing file may belong to another user.
 */
async function mergeShallow(source: string, destination: string) {
  const merged = [
    ...new Set([
      ...(await shallowLines(destination)),
      ...(await shallowLines(source)),
    ]),
  ].toSorted();
  const temporary = `${destination}.tmp-${crypto.randomUUID()}`;
  await Bun.write(temporary, `${merged.join("\n")}\n`);
  await rename(temporary, destination);
}

/**
 * Removes the commit graph from a checkout that is about to be shallow.
 *
 * Every checkout ends shallow, and Git neither writes nor reads a commit graph
 * in a shallow repository. The only reader left is `fsck`, through
 * `git commit-graph verify`, which compares each commit's graph parents with
 * the object database after the shallow file has cut them off. The golden
 * workspace holds full history and the graph `git gc` wrote for it, and a
 * snapshot published from one of its clones carried that graph. A shallow
 * boundary that names a commit the graph also lists, such as a golden commit an
 * earlier generation fetched at depth one or an ancestor of the golden, then
 * reads as "commit-graph parent list is too long". The graph is derived from the
 * objects, so the checkout loses nothing Git reads, and fsck still checks every
 * object.
 */
export async function dropCommitGraph(workspace: string): Promise<void> {
  const info = join(workspace, ".git", "objects", "info");
  await rm(join(info, "commit-graph"), { force: true });
  await rm(join(info, "commit-graphs"), { recursive: true, force: true });
}

/** A seed is copied and checked before Git can advertise any of its objects. */
export async function restoreObjects(
  snapshot: string,
  workspace: string,
  source: { repository: string; commit: string },
  keepShallow = false,
) {
  const { repository, commit } = source;
  const manifest = SnapshotSchema.parse(
    await Bun.file(join(snapshot, "manifest.json")).json(),
  );
  if (manifest.commit !== commit || manifest.repository !== repository)
    throw new Error("Source cache identity mismatch");
  if ((await objectBytes(join(snapshot, "objects"))) !== manifest.objectBytes)
    throw new Error("Source cache size mismatch");
  await cloneTree(
    join(snapshot, "objects"),
    join(workspace, ".git", "objects"),
  );
  // Snapshots published before the checkout dropped the graph still carry one.
  await dropCommitGraph(workspace);
  await (keepShallow
    ? mergeShallow(
        join(snapshot, "shallow"),
        join(workspace, ".git", "shallow"),
      )
    : cp(join(snapshot, "shallow"), join(workspace, ".git", "shallow")));
  if ((await verifyObjects(workspace, commit)) !== manifest.tree)
    throw new Error("Source cache tree mismatch");
  return manifest;
}
