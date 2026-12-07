import { S3Client, type S3ClientConfig } from "@aws-sdk/client-s3";
import { z } from "zod";

const TransientS3ErrorNameSchema = z.object({
  name: z.enum(["TimeoutError", "NetworkingError", "AbortError"]),
});

const TransientS3ErrorCodeSchema = z.object({
  code: z.enum([
    "EAI_AGAIN",
    "ENOTFOUND",
    "ECONNREFUSED",
    "ECONNRESET",
    "ETIMEDOUT",
    "EPIPE",
  ]),
});

const ErrorWithCauseSchema = z.object({
  cause: z.unknown(),
});

/**
 * Identifies transient S3 / network connectivity and timeout failures that
 * Temporal activity retries should absorb without paging error tracking on an
 * individual attempt.
 */
export function isTransientS3Error(error: unknown, depth = 0): boolean {
  if (error === null || error === undefined || depth > 3) {
    return false;
  }
  if (
    TransientS3ErrorNameSchema.safeParse(error).success ||
    TransientS3ErrorCodeSchema.safeParse(error).success
  ) {
    return true;
  }
  const withCause = ErrorWithCauseSchema.safeParse(error);
  return (
    withCause.success &&
    withCause.data.cause !== undefined &&
    isTransientS3Error(withCause.data.cause, depth + 1)
  );
}

/**
 * Creates a configured S3Client for use with S3-compatible storage (like SeaweedFS).
 *
 * Uses forcePathStyle: true to ensure path-style addressing is used instead of
 * virtual-hosted-style. This is required for most S3-compatible storage systems.
 *
 * Example:
 * - Path-style: http://endpoint/bucket/key (what we use)
 * - Virtual-hosted-style: http://bucket.endpoint/key (AWS default, doesn't work with SeaweedFS)
 *
 * `connection` is for tests that point the production client at a local
 * endpoint; it cannot change the timeouts or checksum behavior.
 */
export function createS3Client(
  connection: Pick<S3ClientConfig, "endpoint" | "region" | "credentials"> = {},
): S3Client {
  return new S3Client({
    ...connection,
    forcePathStyle: true,
    // Bound every S3 call. Without these, a blackholed endpoint (or the
    // SDK's IMDS credential probe under bun) hangs the await forever —
    // observed hanging runReport for 180s+ in CI. With timeouts, a dead
    // endpoint becomes a thrown error that best-effort call sites catch.
    requestHandler: {
      connectionTimeout: 3000,
      requestTimeout: 15_000,
    },
    // Checksum only when an operation requires one. By default the SDK
    // checksums every request body, which it cannot do for a streamed file:
    // a replay PUT streams a Node read stream (see
    // `scout-client/replay/object-store.ts`) and failed with "Unable to
    // calculate hash for flowing readable stream". SeaweedFS also doesn't understand
    // the default checksum headers (see `scripts/lib/seaweedfs.ts`). Callers
    // that need integrity verify it themselves — a replay's SHA-256 is
    // checked before it is stored.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
}
