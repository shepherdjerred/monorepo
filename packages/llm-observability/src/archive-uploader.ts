import { gunzipSync } from "node:zlib";
import { createSignedS3Request } from "@shepherdjerred/s3-signed-request";

export type ArchiveConfig = {
  bucket: string;
  prefix: string;
  region: string;
  endpoint: string;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string | undefined;
  forcePathStyle: boolean;
};

/**
 * Bound on every archive S3 read. Archived payloads are multi-megabyte gzipped
 * JSON envelopes stored in in-cluster SeaweedFS, so 30s is generous headroom
 * while still preventing Hub trace hydration from hanging on a stalled socket.
 */
const S3_REQUEST_TIMEOUT_MS = 30_000;

/**
 * Download and decompress an archived object.
 *
 * A missing object (HTTP 404) returns undefined while authentication and
 * storage failures throw — a caller must never mistake an unavailable archive
 * for an absent one.
 */
export async function readArchiveObject(
  config: ArchiveConfig,
  key: string,
): Promise<string | undefined> {
  const signal = AbortSignal.timeout(S3_REQUEST_TIMEOUT_MS);
  const response = await fetch(
    createSignedS3Request(config, {
      method: "GET",
      key,
      signal,
    }),
    { signal },
  );
  if (response.status === 404) return undefined;
  if (!response.ok) {
    throw new Error(
      `S3 archive read failed (${String(response.status)}): ${response.statusText}`,
    );
  }
  return gunzipSync(Buffer.from(await response.arrayBuffer())).toString("utf8");
}
