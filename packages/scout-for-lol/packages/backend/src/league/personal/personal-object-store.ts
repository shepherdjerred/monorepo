import { randomUUID } from "node:crypto";
import { DeleteObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { z } from "zod";
import {
  enumerateRawObjects,
  readRawObjectBytes,
} from "#src/report-store/s3-raw-source.ts";
import {
  computeSha256Digest,
  putContentAddressedObject,
} from "#src/storage/object-integrity.ts";

/** Saved games live here and nowhere else; the main store reads `games/`. */
export const PERSONAL_GAMES_PREFIX = "personal/v1/games/";
/** Kept for a day, with no player IDs in them. */
export const PERSONAL_TIMELINES_PREFIX = "personal/v1/timelines/";

/**
 * By name and not by status: a bucket that is gone answers 404 as well, and
 * that must stop a build.
 */
const MissingFileSchema = z.object({
  name: z.enum(["NoSuchKey", "NotFound"]),
});

/** How long one upload may take, retries included. */
const PERSONAL_PUT_DEADLINE_MS = 60_000;
/** How long one read may take, body and retries included. */
const PERSONAL_READ_DEADLINE_MS = 20_000;
/** One file that hangs mustn't hold up a whole sweep. */
const PERSONAL_DELETE_DEADLINE_MS = 20_000;

export type PersonalObject = {
  objectKey: string;
  digest: string;
  bytes: Uint8Array;
};

export type PersonalObjectStore = {
  put: (object: PersonalObject) => Promise<void>;
  /** `null` when there is no such file; a bucket that fails or hangs throws. */
  read: (
    objectKey: string,
    abortSignal?: AbortSignal,
  ) => Promise<Uint8Array | null>;
  /** Deleting a file that isn't there is no error. */
  delete: (objectKey: string, abortSignal?: AbortSignal) => Promise<void>;
  list: (
    prefix: string,
    abortSignal?: AbortSignal,
  ) => AsyncIterable<{ key: string; lastModified: Date }>;
};

/**
 * A new name for every save, even of the same bytes. Were the digest the whole
 * name, a file could be written again after its name went on the deletion
 * list, and then be deleted while a game list needs it. The name says nothing
 * about the game, because uploads are logged by name.
 */
export function newPersonalObject(bytes: Uint8Array): PersonalObject {
  const digest = computeSha256Digest(bytes);
  return {
    objectKey: `${PERSONAL_GAMES_PREFIX}${randomUUID()}-${digest}.json.zst`,
    digest,
    bytes,
  };
}

/** Gives up on `work` at the signal, even if `work` itself never notices it. */
async function unlessAborted<T>(
  signal: AbortSignal,
  work: () => Promise<T>,
): Promise<T> {
  const aborted = Promise.withResolvers<never>();
  const onAbort = () => {
    aborted.reject(signal.reason);
  };
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    signal.throwIfAborted();
    return await Promise.race([work(), aborted.promise]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export function createS3PersonalObjectStore(
  client: S3Client,
  bucket: string,
  readDeadlineMs = PERSONAL_READ_DEADLINE_MS,
): PersonalObjectStore {
  return {
    async put({ objectKey, bytes }) {
      await putContentAddressedObject({
        client,
        bucket,
        key: objectKey,
        body: bytes,
        contentType: "application/zstd",
        metadata: { source: "personal-games", schema: "personal-v1" },
        errorContext: "personal game",
        retryContext: "a personal game",
        // A save that outlives its deadline could write a file that the sweep
        // has already deleted (`PERSONAL_SAVE_LEASE_MS`).
        abortSignal: AbortSignal.timeout(PERSONAL_PUT_DEADLINE_MS),
      });
    },
    async read(objectKey, abortSignal) {
      // The client's own request timeout only logs a warning, and doesn't
      // cover the body.
      const deadline = AbortSignal.timeout(readDeadlineMs);
      const signal =
        abortSignal === undefined
          ? deadline
          : AbortSignal.any([deadline, abortSignal]);
      try {
        return await unlessAborted(
          signal,
          async () =>
            await readRawObjectBytes(client, bucket, objectKey, {
              abortSignal: signal,
            }),
        );
      } catch (error) {
        if (MissingFileSchema.safeParse(error).success) return null;
        throw error;
      }
    },
    async delete(objectKey, abortSignal) {
      const deadline = AbortSignal.timeout(PERSONAL_DELETE_DEADLINE_MS);
      await client.send(
        new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }),
        {
          abortSignal:
            abortSignal === undefined
              ? deadline
              : AbortSignal.any([deadline, abortSignal]),
        },
      );
    },
    async *list(prefix, abortSignal) {
      for await (const object of enumerateRawObjects(
        client,
        bucket,
        prefix,
        abortSignal === undefined ? {} : { abortSignal },
      )) {
        if (object.lastModified === undefined) {
          throw new Error("The bucket listed a file with no date");
        }
        yield { key: object.key, lastModified: object.lastModified };
      }
    },
  };
}
