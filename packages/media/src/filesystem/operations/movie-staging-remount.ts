import nodePath from "node:path";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  advanceMovieStagingDigest,
  MovieStagingDigestStateSchema,
  snapshotMovieStagingDigestFile,
} from "#filesystem/movie-staging-digest.ts";
import {
  FileOperationConflict,
  type MediaFileRoots,
} from "#filesystem/operations-types.ts";
import { outside } from "#filesystem/operations-io.ts";
import { ExclusiveCopyReceiptSchema } from "#filesystem/verification.ts";
import type { MovieStagingCopyState } from "#filesystem/movie-staging-copy.ts";

export const MovieStagingRemountSchema = z.strictObject({
  receipt: ExclusiveCopyReceiptSchema,
  sourceDigest: MovieStagingDigestStateSchema,
  scratchDigest: MovieStagingDigestStateSchema.optional(),
});
type Remount = z.infer<typeof MovieStagingRemountSchema>;
type Receipt = z.infer<typeof ExclusiveCopyReceiptSchema>;
type FileIdentity = Receipt["source"];
type RemountInput = {
  source: string;
  partial: string;
  roots: MediaFileRoots;
  checksum: string;
  copy: MovieStagingCopyState;
  receipt: Receipt;
  state: Remount | undefined;
  checkpoint: () => Promise<void>;
};

/** A complete copy can earn a fresh receipt by re-reading both unchanged inodes. */
export async function reproveRemountedMovieCopy(input: RemountInput) {
  requireCompleteReceipt(input.copy, input.receipt);
  const current: Receipt = {
    schemaVersion: 1,
    source: await snapshotMovieStagingDigestFile(input.source),
    partial: await snapshotMovieStagingDigestFile(input.partial),
  };
  requireRemount(input.roots, input.receipt, current);
  const saved = retainedRemount(input, current);
  const source = await advanceMovieStagingDigest({
    path: input.source,
    expected: current.source,
    checksum: input.checksum,
    state: saved?.sourceDigest,
    checkpoint: input.checkpoint,
  });
  if (source.status === "checkpoint") {
    return {
      status: "checkpoint" as const,
      state: { receipt: current, sourceDigest: source.state },
    };
  }
  const scratch = await advanceMovieStagingDigest({
    path: input.partial,
    expected: current.partial,
    checksum: input.checksum,
    state: saved?.scratchDigest,
    checkpoint: input.checkpoint,
  });
  if (scratch.status === "checkpoint") {
    return {
      status: "checkpoint" as const,
      state: {
        receipt: current,
        sourceDigest: source.state,
        scratchDigest: scratch.state,
      },
    };
  }
  return {
    status: "verified" as const,
    receipt: current,
    digest: scratch.state,
  };
}

function retainedRemount(input: RemountInput, current: Receipt) {
  const saved = input.state;
  if (saved === undefined || isDeepStrictEqual(saved.receipt, current))
    return saved;
  // A second remount starts both hashes at zero. Same-namespace mutation
  // instead invalidates the reproof just as it invalidates a normal receipt.
  requireRemount(input.roots, saved.receipt, current);
  return;
}

function requireCompleteReceipt(copy: MovieStagingCopyState, receipt: Receipt) {
  if (
    copy.phase !== "copying" ||
    copy.appendEnd !== undefined ||
    receipt.source.sizeBytes === "0" ||
    receipt.source.sizeBytes !== receipt.partial.sizeBytes ||
    !isDeepStrictEqual(copy.source, receipt.source) ||
    !isDeepStrictEqual(copy.partial, receipt.partial)
  )
    throw new FileOperationConflict(
      "Movie remount requires a complete saved copy",
    );
}

function requireRemount(
  roots: MediaFileRoots,
  previous: Receipt,
  current: Receipt,
) {
  // The Plex-excluded control directory sits on the movie library volume.
  // Its library root is also part of the unchanged native ancestry.
  const scratchRoot =
    roots.controlPolicy === "plex-excluded" ? roots.library : roots.control;
  const sourceChanged = checkRemountedFile(
    previous.source,
    current.source,
    roots.downloads,
  );
  const scratchChanged = checkRemountedFile(
    previous.partial,
    current.partial,
    scratchRoot,
  );
  if (!sourceChanged && !scratchChanged)
    throw new FileOperationConflict(
      "Movie staging copy has no outer remount evidence",
    );
}

function checkRemountedFile(
  previous: FileIdentity,
  current: FileIdentity,
  root: string,
) {
  if (
    previous.device !== current.device ||
    previous.inode !== current.inode ||
    previous.mtimeNs !== current.mtimeNs ||
    previous.sizeBytes !== current.sizeBytes ||
    previous.ancestors.length !== current.ancestors.length
  )
    throw new FileOperationConflict(
      "Movie staging file changed across remount",
    );

  const anchor = nodePath.resolve(root);
  const rootIndex = current.ancestors.findIndex(({ path }) => path === anchor);
  if (rootIndex === -1)
    throw new FileOperationConflict(
      "Movie staging path escapes its storage root",
    );
  let remounted = false;
  for (const [index, parent] of current.ancestors.entries()) {
    const saved = previous.ancestors[index];
    if (saved?.path !== parent.path)
      throw new FileOperationConflict("Movie staging ancestor path changed");
    if (isDeepStrictEqual(saved, parent)) continue;
    if (index <= rootIndex || outside(nodePath.relative(parent.path, anchor)))
      throw new FileOperationConflict("Movie staging storage ancestry changed");
    remounted = true;
  }
  if (previous.ctimeNs !== current.ctimeNs && !remounted)
    throw new FileOperationConflict(
      "Movie staging file changed without remount evidence",
    );
  return remounted;
}
