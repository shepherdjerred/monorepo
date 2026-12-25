/**
 * A checkout kept between runs, one per source worktree, so the merge result
 * can be built and judged without touching the author's files. Its
 * `node_modules` survive, which keeps the next run's install near instant.
 */

import { createHash } from "node:crypto";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { gitText } from "./git.ts";

const SOURCE_FILE = "source.txt";

async function exists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return false;
    }
    throw error;
  }
}

/** Removes the checkouts whose source worktree no longer exists. */
async function prune(root: string, cacheRoot: string): Promise<void> {
  let removed = false;
  for (const name of await readdir(cacheRoot)) {
    const source = Bun.file(path.join(cacheRoot, name, SOURCE_FILE));
    if (!(await source.exists())) continue;
    const worktree = await source.text();
    if (await exists(worktree)) continue;
    await rm(path.join(cacheRoot, name), { recursive: true, force: true });
    removed = true;
  }
  if (removed) await gitText(root, ["worktree", "prune"]);
}

/** Checks `commit` out in this worktree's scratch checkout and returns it. */
export async function prepareScratch(
  root: string,
  cacheRoot: string,
  commit: string,
): Promise<string> {
  const name = createHash("sha256").update(root).digest("hex").slice(0, 8);
  const directory = path.join(cacheRoot, name);
  const tree = path.join(directory, "tree");
  await mkdir(directory, { recursive: true });
  await Bun.write(path.join(directory, SOURCE_FILE), root);
  await prune(root, cacheRoot);
  if (await exists(path.join(tree, ".git"))) {
    try {
      await gitText(tree, [
        "checkout",
        "--quiet",
        "--force",
        "--detach",
        commit,
      ]);
      await gitText(tree, ["clean", "--quiet", "--force", "-d"]);
      return tree;
    } catch (error) {
      // A killed run can leave a lock or a half-written index behind.
      console.warn(`gates: recreating ${tree}: ${String(error)}`);
    }
  }
  await rm(tree, { recursive: true, force: true });
  await gitText(root, ["worktree", "prune"]);
  await gitText(root, ["worktree", "add", "--quiet", "--detach", tree, commit]);
  return tree;
}
