import { lstat, mkdir, realpath, rm } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { CommitSchema, git, verifyObjects } from "./git.ts";
import { COMPACT_GOLDEN } from "./golden.ts";

async function requireDirectory(directory: string): Promise<void> {
  const info = await lstat(directory);
  if (!info.isDirectory())
    throw new Error(`Expected a real directory at ${directory}`);
}

/**
 * Publish beside the full object database, never in it. A local fetch over
 * Git's file transport builds a self-contained pack without borrowing objects,
 * carrying over repository config, or contacting the upstream server.
 */
export async function publishCompactGolden(
  workspace: string,
  staging: string,
  commit: string,
): Promise<void> {
  CommitSchema.parse(commit);
  for (const root of [workspace, staging]) {
    await requireDirectory(root);
    await requireDirectory(path.join(root, ".git"));
    if ((await git(root, ["rev-parse", "HEAD"])) !== commit)
      throw new Error("Compact golden source differs from the selected commit");
  }
  if ((await realpath(workspace)) === (await realpath(staging)))
    throw new Error("Compact golden requires a separate staging checkout");

  const store = path.join(staging, COMPACT_GOLDEN);
  // A refresh can itself start from a golden. Discard that generation's
  // compact pack only in staging, without following a symlink into a volume.
  try {
    await requireDirectory(store);
    await rm(store, { recursive: true });
  } catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ENOENT"))
      throw error;
  }
  await mkdir(store);
  await fetchGoldenPack(workspace, store, commit, 1);
  const shallow = await Bun.file(path.join(store, "shallow")).text();
  if (shallow.trim() !== commit)
    throw new Error(
      "Compact golden shallow boundary differs from the selected commit",
    );
}

/** Build and check a self-contained pack over the local Git transport. */
export async function fetchGoldenPack(
  workspace: string,
  store: string,
  commit: string,
  depth: number,
): Promise<void> {
  await git(store, ["init", "--bare", "--quiet", "--template="]);
  await git(store, [
    "-c",
    "pack.threads=2",
    "-c",
    "fetch.unpackLimit=1",
    "fetch",
    "--no-tags",
    `--depth=${depth.toString()}`,
    "--no-filter",
    "--no-recurse-submodules",
    "--no-write-fetch-head",
    "--upload-pack=git -c pack.threads=2 -c core.hooksPath=/dev/null upload-pack",
    pathToFileURL(workspace).href,
    commit,
  ]);
  const tree = await verifyObjects(store, commit);
  if (tree !== (await git(workspace, ["rev-parse", "HEAD^{tree}"])))
    throw new Error("Compact golden tree differs from the selected source");
}
