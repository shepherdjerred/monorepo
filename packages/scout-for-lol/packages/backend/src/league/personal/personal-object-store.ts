import { randomUUID } from "node:crypto";
import type { S3Client } from "@aws-sdk/client-s3";
import {
  computeSha256Digest,
  putContentAddressedObject,
} from "#src/storage/object-integrity.ts";

/** Saved games live here and nowhere else; the main store reads `games/`. */
const PERSONAL_GAMES_PREFIX = "personal/v1/games/";

/** How long one upload may take, retries included. */
const PERSONAL_PUT_DEADLINE_MS = 60_000;

export type PersonalObject = {
  objectKey: string;
  digest: string;
  bytes: Uint8Array;
};

export type PersonalObjectStore = {
  put: (object: PersonalObject) => Promise<void>;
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
  };
}
