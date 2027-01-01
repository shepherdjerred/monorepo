import { randomUUID } from "node:crypto";
import { DeleteObjectCommand, type S3Client } from "@aws-sdk/client-s3";
import { enumerateRawObjects } from "#src/report-store/s3-raw-source.ts";
import {
  computeSha256Digest,
  putContentAddressedObject,
} from "#src/storage/object-integrity.ts";

/** Saved games live here and nowhere else; the main store reads `games/`. */
export const PERSONAL_GAMES_PREFIX = "personal/v1/games/";
/** Kept for a day, with no player IDs in them. */
export const PERSONAL_TIMELINES_PREFIX = "personal/v1/timelines/";

/** How long one upload may take, retries included. */
const PERSONAL_PUT_DEADLINE_MS = 60_000;

export type PersonalObject = {
  objectKey: string;
  digest: string;
  bytes: Uint8Array;
};

export type PersonalObjectStore = {
  put: (object: PersonalObject) => Promise<void>;
  /** Deleting a file that isn't there is no error. */
  delete: (objectKey: string) => Promise<void>;
  list: (prefix: string) => AsyncIterable<{ key: string; lastModified: Date }>;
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

export function createS3PersonalObjectStore(
  client: S3Client,
  bucket: string,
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
    async delete(objectKey) {
      await client.send(
        new DeleteObjectCommand({ Bucket: bucket, Key: objectKey }),
      );
    },
    async *list(prefix) {
      for await (const object of enumerateRawObjects(client, bucket, prefix)) {
        if (object.lastModified === undefined) {
          throw new Error("The bucket listed a file with no date");
        }
        yield { key: object.key, lastModified: object.lastModified };
      }
    },
  };
}
