import { lstat, readdir, rename, rm } from "node:fs/promises";
import nodePath from "node:path";
import { z } from "zod";
import { CommitSchema } from "./git.ts";

/**
 * A workspace cloned from the golden snapshot starts as the golden checkout:
 * a main commit with dependencies installed. This untracked file at the
 * repository root names that commit. Checkout moves the clone to the requested
 * commit and removes the file, so its presence means "unconverted clone".
 */
export const GOLDEN_MARKER = ".ci-golden";
/** An additional, verified depth-one object store on the NVMe golden. */
export const COMPACT_GOLDEN = ".git/ci-compact";
/** Where the maintenance publisher mounts the golden claim. */
export const GOLDEN_ROOT = "/woodpecker/golden";
/** Where the RAM golden seed mounts the RAM pool's golden claim. */
export const GOLDEN_RAM_ROOT = "/woodpecker/golden-ram";
/** Where Woodpecker mounts each workflow's workspace claim. */
export const WORKSPACE_ROOT = "/woodpecker";

export const TrainPackSchema = z.object({
  pack: CommitSchema,
  shallow: z.array(CommitSchema).min(1),
});
export const GoldenMarkerSchema = z.object({
  version: z.literal(1),
  commit: CommitSchema,
  compact: z.literal(true).optional(),
  trainPack: TrainPackSchema.optional(),
});
export type GoldenMarker = z.infer<typeof GoldenMarkerSchema>;

export async function goldenMarker(
  workspace: string,
): Promise<GoldenMarker | undefined> {
  const path = nodePath.join(workspace, GOLDEN_MARKER);
  try {
    const info = await lstat(path);
    if (!info.isFile())
      throw new Error("Golden workspace marker is not a file");
  } catch (error) {
    if (missing(error)) return undefined;
    throw error;
  }
  return GoldenMarkerSchema.parse(await Bun.file(path).json());
}

/** Prepared page builds still need the golden's complete Git object store. */
export async function clearWorkspace(
  workspace: string,
  options?: { keepMetadata: true },
): Promise<void> {
  for (const entry of await readdir(workspace)) {
    if (options?.keepMetadata && (entry === ".git" || entry === GOLDEN_MARKER))
      continue;
    await rm(nodePath.join(workspace, entry), { recursive: true, force: true });
  }
}

function missing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/**
 * Moves a complete tree to `target`, retiring any tree already there. The
 * golden claim may be snapshotted at any moment, and a recursive delete or
 * copy in place would leave a snapshot with a partial checkout, possibly
 * still marked. Renames leave only the old tree, no tree, or the new tree;
 * a clone of "no tree" is an ordinary empty workspace.
 */
type SyncTreeOptions = {
  /** `uid:gid` every copied file is given; omitted, ownership is preserved. */
  readonly owner?: string;
  /** The RAM pool keeps only the full history used by its own workflows. */
  readonly omitCompact?: boolean;
};

/**
 * Makes `target` an exact copy of `source` in place with `rsync`: obsolete
 * files (such as repacked git packfiles) are deleted before transferring new
 * ones (`--delete-before`) so a quota-bounded ZFS dataset does not hold both
 * the old and replacement packfiles at once. A file whose size or modification
 * time differs is rewritten, modes, times, symlinks and hard links are kept,
 * and a file that already matches is not touched. On a ZFS dataset with a
 * snapshot, only the rewritten files' blocks become new. The golden marker is
 * never copied or deleted; the caller writes it once the tree is complete.
 */
export async function syncTree(
  source: string,
  target: string,
  options: SyncTreeOptions = {},
): Promise<void> {
  const sync = Bun.spawn(
    [
      "rsync",
      "-aH",
      "--numeric-ids",
      "--delete-before",
      `--exclude=/${GOLDEN_MARKER}`,
      // Hide on the sender only. Unlike an exclusion, this also removes a
      // stale compact pack from the receiving volume on the next sync.
      ...(options.omitCompact === true
        ? [`--filter=H /${COMPACT_GOLDEN}`]
        : []),
      ...(options.owner === undefined ? [] : [`--chown=${options.owner}`]),
      `${source}/`,
      `${target}/`,
    ],
    { stdout: "ignore", stderr: "pipe", windowsHide: true },
  );
  const code = await sync.exited;
  if (code !== 0)
    throw new Error(
      `rsync ${source} to ${target} exited ${String(code)}: ${await new Response(sync.stderr).text()}`,
    );
}

export async function replaceTree(
  staging: string,
  target: string,
): Promise<void> {
  const retired = `${target}.retired`;
  await rm(retired, { recursive: true, force: true });
  try {
    await rename(target, retired);
  } catch (error) {
    if (!missing(error)) throw error;
  }
  await rename(staging, target);
  await rm(retired, { recursive: true, force: true });
}
