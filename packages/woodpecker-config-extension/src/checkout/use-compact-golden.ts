import { lstat, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import path from "node:path";
import { git } from "./git.ts";
import { COMPACT_GOLDEN } from "./golden.ts";
const { join } = path;

/**
 * A private ZFS clone can adopt the publisher's depth-one objects by rename.
 * Retain the index so reset only writes changed files. Start with fresh Git
 * metadata so a ref or reflog from the full clone cannot name absent history.
 * The ordinary exact fetch still checks the entire resulting store.
 */
export async function useCompactGolden(
  workspace: string,
  repository: string,
  commit: string,
): Promise<void> {
  const metadata = join(workspace, ".git");
  const store = join(workspace, COMPACT_GOLDEN);
  for (const directory of [metadata, store, join(store, "objects")]) {
    const info = await lstat(directory);
    if (!info.isDirectory())
      throw new Error("Invalid compact golden directory");
  }
  const boundary = join(store, "shallow");
  const shallow = await lstat(boundary);
  const index = await lstat(join(metadata, "index"));
  if (
    !shallow.isFile() ||
    !index.isFile() ||
    (await Bun.file(boundary).text()) !== `${commit}\n` ||
    (await git(workspace, ["rev-parse", "HEAD"])) !== commit
  ) {
    throw new Error("Compact golden differs from the marked checkout");
  }

  const retired = await mkdtemp(join(workspace, ".golden-"));
  await rename(metadata, join(retired, ".git"));
  await mkdir(metadata);
  await rename(join(retired, ".git", "index"), join(metadata, "index"));
  for (const entry of ["objects", "shallow"]) {
    await rename(join(retired, COMPACT_GOLDEN, entry), join(metadata, entry));
  }
  await rm(retired, { recursive: true });
  await git(workspace, ["init", "--quiet", "--template="]);
  await git(workspace, ["remote", "add", "origin", repository]);
}
