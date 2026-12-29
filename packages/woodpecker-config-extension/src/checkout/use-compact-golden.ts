import { pathToFileURL } from "node:url";
import { link, lstat, mkdir, mkdtemp, rename, rm } from "node:fs/promises";
import path from "node:path";
import { git } from "./git.ts";
import { COMPACT_GOLDEN, type GoldenMarker } from "./golden.ts";
const { join } = path;
type TrainPack = NonNullable<GoldenMarker["trainPack"]>;

async function requireDirectory(directory: string): Promise<void> {
  const info = await lstat(directory);
  if (!info.isDirectory()) throw new Error("Invalid compact golden directory");
}

async function takeTrainPack(
  retired: string,
  metadata: string,
  train: TrainPack,
  keepSource: boolean,
) {
  const objects = join(retired, ".git", "objects");
  const source = join(objects, "pack");
  await requireDirectory(objects);
  await requireDirectory(source);
  const destination = join(metadata, "objects", "pack");
  await mkdir(destination, { recursive: true });
  for (const extension of ["pack", "idx"]) {
    const file = `pack-${train.pack}.${extension}`;
    const info = await lstat(join(source, file));
    if (!info.isFile()) throw new Error("Invalid train pack file");
    const transfer = keepSource ? link : rename;
    await transfer(join(source, file), join(destination, file));
  }
  await Bun.write(join(metadata, "shallow"), `${train.shallow.join("\n")}\n`);
}

async function checkCompactBoundary(workspace: string, commit: string) {
  const store = join(workspace, COMPACT_GOLDEN);
  await requireDirectory(store);
  await requireDirectory(join(store, "objects"));
  const boundary = join(store, "shallow");
  const info = await lstat(boundary);
  if (!info.isFile() || (await Bun.file(boundary).text()) !== `${commit}\n`)
    throw new Error("Compact golden differs from the marked checkout");
}

/**
 * A private ZFS clone can adopt the publisher's checked objects by rename.
 * Retain the index so reset only writes changed files. Start with fresh Git
 * metadata so a ref or reflog from the full clone cannot name absent history.
 * The ordinary exact fetch still checks the entire resulting store.
 */
export async function useCompactGolden(
  workspace: string,
  repository: string,
  commit: string,
  { train, keepSource }: { train: TrainPack | undefined; keepSource: boolean },
) {
  const metadata = join(workspace, ".git");
  await requireDirectory(metadata);
  if (train === undefined) await checkCompactBoundary(workspace, commit);
  const index = await lstat(join(metadata, "index"));
  if (
    !index.isFile() ||
    (await git(workspace, ["rev-parse", "HEAD"])) !== commit
  ) {
    throw new Error("Compact golden differs from the marked checkout");
  }

  const retired = await mkdtemp(join(workspace, ".golden-"));
  await rename(metadata, join(retired, ".git"));
  await mkdir(metadata);
  await rename(join(retired, ".git", "index"), join(metadata, "index"));
  if (train === undefined) {
    for (const entry of ["objects", "shallow"])
      await rename(join(retired, COMPACT_GOLDEN, entry), join(metadata, entry));
  } else {
    await takeTrainPack(retired, metadata, train, keepSource);
  }
  const retire = () => rm(retired, { recursive: true });
  if (!keepSource) await retire();
  await git(workspace, ["init", "--quiet", "--template="]);
  await git(workspace, ["remote", "add", "origin", repository]);
  await git(workspace, ["update-ref", "--no-deref", "HEAD", commit]);
  // A detached HEAD alone is not a named negotiation tip. Train verify
  // keeps the named ref until its own fetch refreshes the default branch.
  if (train !== undefined) {
    await git(workspace, ["update-ref", "refs/remotes/origin/main", commit]);
    // Page jobs already fetched their target in the full clone. Negotiate
    // against the same pack locally, then retire the full store before reset.
    return keepSource
      ? { remote: pathToFileURL(retired).href, release: retire }
      : {};
  }
  const ref = "refs/heads/cache-seed";
  await git(workspace, ["update-ref", ref, commit]);
  return { release: () => git(workspace, ["update-ref", "-d", ref]) };
}
