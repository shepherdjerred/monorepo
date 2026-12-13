import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import {
  advanceMovieStagingCopy,
  MovieStagingCopyStateSchema,
  movieStagingPartialPath,
} from "#filesystem/movie-staging-copy.ts";
import {
  advanceMovieStagingDigest,
  MovieStagingDigestStateSchema,
  snapshotMovieStagingDigestFile,
} from "#filesystem/movie-staging-digest.ts";
import {
  assertExclusiveCopyReceipt,
  ExclusiveCopyReceiptSchema,
} from "#filesystem/verification.ts";
import {
  FileOperationConflict,
  type MediaFileRoots,
} from "#filesystem/operations-types.ts";
import { exists } from "#filesystem/operations-io.ts";
import { ContentProof } from "#filesystem/content-proof.ts";
import {
  MovieStagingRemountSchema,
  reproveRemountedMovieCopy,
} from "./movie-staging-remount.ts";

export const MovieStagingJournalSchema = z.strictObject({
  copy: MovieStagingCopyStateSchema.optional(),
  receipt: ExclusiveCopyReceiptSchema.optional(),
  digest: MovieStagingDigestStateSchema.optional(),
  recoveryDigest: MovieStagingDigestStateSchema.optional(),
  remount: MovieStagingRemountSchema.optional(),
});
type MovieStagingJournal = z.infer<typeof MovieStagingJournalSchema>;
type CopyReceipt = z.infer<typeof ExclusiveCopyReceiptSchema>;
type FileIdentity = CopyReceipt["partial"];

export class MovieStagingCheckpoint extends Error {}

type MoviePreparation = {
  source: string;
  staged: string;
  roots: MediaFileRoots;
  checksum: string;
  state: MovieStagingJournal;
  persist: (
    state: MovieStagingJournal,
    validate?: () => Promise<void>,
  ) => Promise<void>;
  checkpoint: (phase: string) => Promise<void>;
  beforeEffect: () => void;
  minimumFreeBytes?: number;
};

export async function prepareResumableMovie(input: MoviePreparation) {
  const initial = await prepareMovieCopy(input);
  const { copy, receipt } = initial;
  if (copy === undefined || receipt === undefined)
    throw new FileOperationConflict("Missing staged movie copy receipt");
  const partial = movieStagingPartialPath(input.staged, copy.scratchId);
  const recovering = await exists(input.staged);
  const { state, expected } = await requireMovieCopy(input, initial, {
    partial,
    recovering,
    copy,
    receipt,
  });
  const measured = await advanceMovieStagingDigest({
    path: recovering ? input.staged : partial,
    expected,
    checksum: input.checksum,
    state: recovering ? state.recoveryDigest : state.digest,
    checkpoint: () => input.checkpoint("hashing"),
  });
  const next = recovering
    ? { ...state, recoveryDigest: measured.state }
    : { ...state, digest: measured.state };
  if (!isDeepStrictEqual(state, next)) await input.persist(next);
  if (measured.status === "checkpoint") throw new MovieStagingCheckpoint();

  const content = new ContentProof();
  await content.captureVerified(measured.proof, expected.ancestors);
  await requireMovieCopyAlias(content, {
    staged: input.staged,
    partial,
    recovering,
    expected,
  });
  return { content, partial };
}

async function prepareMovieCopy(
  input: MoviePreparation,
): Promise<MovieStagingJournal> {
  if (input.state.receipt !== undefined) return input.state;
  if (
    (await exists(input.staged)) ||
    input.state.digest !== undefined ||
    input.state.remount !== undefined
  )
    throw new FileOperationConflict(
      "Unacknowledged staged artifact requires recovery",
    );
  let state = input.state;
  const copied = await advanceMovieStagingCopy({
    source: input.source,
    staged: input.staged,
    state: state.copy,
    persist: async (copy) => {
      state = { copy };
      await input.persist(state);
    },
    checkpoint: () => input.checkpoint("copying"),
    beforeEffect: input.beforeEffect,
    ...(input.minimumFreeBytes === undefined
      ? {}
      : { minimumFreeBytes: input.minimumFreeBytes }),
  });
  if (copied.status === "checkpoint") throw new MovieStagingCheckpoint();
  if (state.copy === undefined)
    throw new Error("Missing staged movie copy allocation");
  const next = { copy: state.copy, receipt: copied.receipt };
  await input.persist(next);
  return next;
}

async function requireMovieCopy(
  input: MoviePreparation,
  state: MovieStagingJournal,
  {
    partial,
    recovering,
    copy,
    receipt,
  }: {
    partial: string;
    recovering: boolean;
    copy: z.infer<typeof MovieStagingCopyStateSchema>;
    receipt: CopyReceipt;
  },
): Promise<{ state: MovieStagingJournal; expected: FileIdentity }> {
  if (!recovering)
    return requireUnstagedMovieCopy(input, state, { copy, receipt, partial });
  if (state.remount !== undefined)
    throw new FileOperationConflict(
      "Staged alias appeared during movie remount verification",
    );
  const expected = await snapshotMovieStagingDigestFile(input.staged);
  if (
    state.digest?.status !== "verified" ||
    state.digest.path !== partial ||
    state.digest.sha256 !== input.checksum ||
    !isDeepStrictEqual(state.digest.expected, receipt.partial) ||
    !matchesBeforeStaging(expected, receipt.partial) ||
    !isDeepStrictEqual(
      await snapshotMovieStagingDigestFile(input.source),
      receipt.source,
    )
  )
    throw new FileOperationConflict(
      "Unacknowledged staged artifact requires recovery",
    );
  return { state, expected };
}

async function requireUnstagedMovieCopy(
  input: MoviePreparation,
  state: MovieStagingJournal,
  {
    copy,
    receipt,
    partial,
  }: {
    copy: z.infer<typeof MovieStagingCopyStateSchema>;
    receipt: CopyReceipt;
    partial: string;
  },
) {
  if (state.recoveryDigest !== undefined)
    throw new FileOperationConflict("Previously staged movie disappeared");
  if (state.remount === undefined) {
    try {
      await assertExclusiveCopyReceipt(input.source, partial, receipt);
      return { state, expected: receipt.partial };
    } catch (error) {
      if (!(error instanceof FileOperationConflict)) throw error;
    }
  }
  const verify = (current: CopyReceipt) => async () => {
    if (await exists(input.staged))
      throw new FileOperationConflict(
        "Staged alias appeared during movie remount verification",
      );
    await assertExclusiveCopyReceipt(input.source, partial, current);
  };
  input.beforeEffect();
  const reproof = await reproveRemountedMovieCopy({
    source: input.source,
    partial,
    roots: input.roots,
    checksum: input.checksum,
    copy,
    receipt,
    state: state.remount,
    checkpoint: async () => {
      await input.checkpoint("hashing");
      input.beforeEffect();
    },
  });
  if (reproof.status === "checkpoint") {
    await input.persist(
      { ...state, remount: reproof.state },
      verify(reproof.state.receipt),
    );
    throw new MovieStagingCheckpoint();
  }
  const next: MovieStagingJournal = {
    copy: {
      phase: "copying",
      scratchId: copy.scratchId,
      ...reproof.receipt,
    },
    receipt: reproof.receipt,
    digest: reproof.digest,
  };
  await input.persist(next, verify(reproof.receipt));
  return { state: next, expected: reproof.receipt.partial };
}

async function requireMovieCopyAlias(
  content: ContentProof,
  {
    staged,
    partial,
    recovering,
    expected,
  }: {
    staged: string;
    partial: string;
    recovering: boolean;
    expected: FileIdentity;
  },
) {
  if (
    recovering &&
    (await exists(partial)) &&
    !isDeepStrictEqual(await snapshotMovieStagingDigestFile(partial), expected)
  )
    throw new FileOperationConflict("Staged movie scratch was replaced");
  const other = recovering ? partial : staged;
  await content.capture(
    other,
    () => Promise.resolve(),
    () => {
      throw new FileOperationConflict("Unexpected staged movie alias appeared");
    },
  );
  content.seal();
  if ((await content.digest(other)) !== null) {
    if (!recovering) {
      throw new FileOperationConflict("Staged destination is occupied");
    }
    const alias = await content.verifiedFile(partial);
    if (
      String(alias.dev) !== expected.device ||
      String(alias.ino) !== expected.inode
    )
      throw new FileOperationConflict("Staged movie scratch was replaced");
  }
}

function matchesBeforeStaging(current: FileIdentity, previous: FileIdentity) {
  return isDeepStrictEqual({ ...current, ctimeNs: previous.ctimeNs }, previous);
}
