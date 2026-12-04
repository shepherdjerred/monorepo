import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { isDeepStrictEqual } from "node:util";
import {
  advanceMovieStagingDigest,
  MovieStagingDigestStateSchema,
  snapshotMovieStagingDigestFile,
} from "#filesystem/movie-staging-digest.ts";
import {
  exists,
  safePath,
  saveOperationJson,
  verifyControlExclusion,
} from "#filesystem/operations-io.ts";
import { OperationLocks } from "#filesystem/operation-locks.ts";
import { IdSchema, type MediaFileRoots } from "#filesystem/operations-types.ts";
import { MovieStagingCheckpoint } from "./movie-staging.ts";

/** Resumable read-only hashing. A later mutation still requires its normal fresh authority. */
export function movieContentMeasurements(input: {
  roots: MediaFileRoots;
  verifyPlexExclusion: ((roots: MediaFileRoots) => Promise<void>) | undefined;
  operationId: string;
  checkpoint: () => Promise<void>;
  assertActive: () => void;
  chunkBytes?: number;
}) {
  const { roots } = input;
  IdSchema.parse(input.operationId);
  const verify = () => verifyControlExclusion(roots, input.verifyPlexExclusion);
  const controlPath = (path: string) =>
    safePath(roots.control, path, true, input.assertActive);
  const locks = new OperationLocks(roots, controlPath, verify);
  return async (
    root: "library" | "control" | "downloads",
    relative: string,
  ) => {
    await verify();
    const filename = await safePath(roots[root], relative, false);
    if (!(await exists(filename))) return null;
    const key = createHash("sha256").update(filename).digest("hex");
    return await locks.withLock(
      `movie-content:${input.operationId}:${key}`,
      async () => {
        const expected = await snapshotMovieStagingDigestFile(filename);
        const journal = await controlPath(
          `measurements/${input.operationId}-${key}.json`,
        );
        const previous = (await exists(journal))
          ? MovieStagingDigestStateSchema.parse(
              JSON.parse(await readFile(journal, "utf8")),
            )
          : undefined;
        // A changed inode or ctime requires a complete new hash. Old digest
        // state can never be applied to a new file or a changed file identity.
        const retained =
          previous !== undefined &&
          isDeepStrictEqual(previous.expected, expected)
            ? previous
            : undefined;
        const measured = await advanceMovieStagingDigest({
          path: filename,
          expected,
          checksum: null,
          state: retained,
          checkpoint: input.checkpoint,
          ...(input.chunkBytes === undefined
            ? {}
            : { chunkBytes: input.chunkBytes }),
        });
        if (!isDeepStrictEqual(previous, measured.state)) {
          const beforeInstall = () => {
            input.assertActive();
            for (const assertHeld of locks.getStore() ?? []) assertHeld();
          };
          beforeInstall();
          await saveOperationJson(journal, measured.state, {
            validateBeforeInstall: verify,
            beforeInstall,
          });
        }
        if (measured.status === "checkpoint")
          throw new MovieStagingCheckpoint();
        return { proof: measured.proof, ancestors: expected.ancestors };
      },
    );
  };
}
