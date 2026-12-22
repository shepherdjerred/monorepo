import {
  GetObjectCommand,
  PutObjectCommand,
  S3ServiceException,
  type S3Client,
} from "@aws-sdk/client-s3";
import { z } from "zod";
import { assertPutIntegrity, computeSha256Digest } from "./object-integrity.ts";

// Per-attempt PUT timeout exceeds S3Client's 15s requestTimeout so the SDK's
// own request timer fires before the outer AbortSignal cuts off slow writes.
const PUT_TIMEOUT_MS = 20_000;
const VERIFY_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_ATTEMPTS = 3;
const DEFAULT_BASE_DELAY_MS = 500;

export const STALE_ARCHIVE_THRESHOLD_MS = 10 * 60_000;

const TRANSIENT_ERROR_NAMES = new Set([
  "AbortError",
  "TimeoutError",
  "RequestTimeout",
]);

const TransientErrorCodeSchema = z.object({
  code: z.enum([
    "ECONNRESET",
    "ECONNREFUSED",
    "ETIMEDOUT",
    "EPIPE",
    "EAI_AGAIN",
    "ENOTFOUND",
    "EHOSTUNREACH",
    "ENETUNREACH",
    "UND_ERR_CONNECT_TIMEOUT",
    "UND_ERR_HEADERS_TIMEOUT",
    "UND_ERR_BODY_TIMEOUT",
    "UND_ERR_SOCKET",
    "TimeoutError",
    "RequestTimeout",
    // PostgreSQL transient disconnect / primary-failover SQLSTATEs
    "25006",
    "57P01",
    "57P02",
    "57P03",
    "08001",
    "08003",
    "08006",
    // Prisma transient connectivity / pool-acquisition codes
    "P1001",
    "P1002",
    "P1008",
    "P1017",
    "P2024",
  ]),
});

const TransientOriginalCodeSchema = z.object({
  originalCode: TransientErrorCodeSchema.shape.code,
});

const PrismaDriverMetaSchema = z.object({
  meta: z.object({
    originalCode: z.unknown().optional(),
    driverAdapterError: z
      .object({
        cause: z.unknown().optional(),
      })
      .optional(),
  }),
});

const NamedErrorSchema = z.object({
  name: z.string(),
});

const ErrorWithCauseSchema = z.object({
  cause: z.unknown(),
});

const TRANSIENT_MESSAGE_PATTERN =
  /socket hang up|request timeout|timed out|connection reset|network error|fetch failed|connection terminated unexpectedly|connection terminated due to connection timeout|timeout exceeded when trying to connect|read-only transaction|database system is (?:shutting down|starting up)|terminating connection due to administrator command|code:\s*`?(?:25006|57P01|57P02|57P03|08001|08003|08006)`?/iu;

export class PendingArchiveError extends AggregateError {
  readonly hasStaleRows: boolean;
  readonly hasNonTransientErrors: boolean;

  constructor(
    errors: readonly unknown[],
    message: string,
    options: {
      readonly hasStaleRows: boolean;
      readonly hasNonTransientErrors: boolean;
    },
  ) {
    super(errors, message);
    this.name = "PendingArchiveError";
    this.hasStaleRows = options.hasStaleRows;
    this.hasNonTransientErrors = options.hasNonTransientErrors;
  }

  get shouldEscalate(): boolean {
    return this.hasStaleRows || this.hasNonTransientErrors;
  }
}

export function createPendingArchiveError(
  message: string,
  failures: readonly { readonly error: unknown; readonly ageMs: number }[],
): PendingArchiveError {
  return new PendingArchiveError(
    failures.map((entry) => entry.error),
    message,
    {
      hasStaleRows: failures.some(
        (entry) => entry.ageMs > STALE_ARCHIVE_THRESHOLD_MS,
      ),
      hasNonTransientErrors: failures.some(
        (entry) => !isTransientStorageError(entry.error),
      ),
    },
  );
}

function isTransientS3Status(error: unknown): boolean {
  if (!(error instanceof S3ServiceException)) {
    return false;
  }
  const status = error.$metadata.httpStatusCode;
  return (
    status !== undefined && (status === 408 || status === 429 || status >= 500)
  );
}

function isDirectTransientStorageError(error: unknown): boolean {
  if (isTransientS3Status(error)) {
    return true;
  }
  const named = NamedErrorSchema.safeParse(error);
  if (named.success && TRANSIENT_ERROR_NAMES.has(named.data.name)) {
    return true;
  }
  if (
    TransientErrorCodeSchema.safeParse(error).success ||
    TransientOriginalCodeSchema.safeParse(error).success
  ) {
    return true;
  }
  return (
    error instanceof Error && TRANSIENT_MESSAGE_PATTERN.test(error.message)
  );
}

function isTransientPrismaDriverMeta(error: unknown, depth: number): boolean {
  const prismaMeta = PrismaDriverMetaSchema.safeParse(error);
  if (!prismaMeta.success) {
    return false;
  }
  if (TransientOriginalCodeSchema.safeParse(prismaMeta.data.meta).success) {
    return true;
  }
  const driverCause = prismaMeta.data.meta.driverAdapterError?.cause;
  return (
    driverCause !== undefined && isTransientStorageError(driverCause, depth + 1)
  );
}

export function isTransientStorageError(error: unknown, depth = 0): boolean {
  if (error === null || error === undefined || depth > 6) {
    return false;
  }
  if (
    isDirectTransientStorageError(error) ||
    isTransientPrismaDriverMeta(error, depth)
  ) {
    return true;
  }
  const withCause = ErrorWithCauseSchema.safeParse(error);
  return (
    withCause.success &&
    withCause.data.cause !== undefined &&
    isTransientStorageError(withCause.data.cause, depth + 1)
  );
}

type RawJsonS3Client = {
  send: ((
    command: PutObjectCommand,
    options?: { abortSignal?: AbortSignal },
  ) => Promise<{ ETag?: string | undefined }>) &
    ((
      command: GetObjectCommand,
      options?: { abortSignal?: AbortSignal },
    ) => Promise<{
      Body?: { transformToByteArray: () => Promise<Uint8Array> } | undefined;
      ContentLength?: number | undefined;
    }>);
};

async function putImmutableRawJsonOnce(
  client: RawJsonS3Client,
  bucket: string,
  object: { key: string; digest: string; bytes: Uint8Array },
  source: string,
): Promise<void> {
  try {
    const stored = await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: object.key,
        Body: object.bytes,
        ContentType: "application/json",
        IfNoneMatch: "*",
        Metadata: { sha256: object.digest, source, archiveversion: "1" },
      }),
      { abortSignal: AbortSignal.timeout(PUT_TIMEOUT_MS) },
    );
    assertPutIntegrity({
      body: object.bytes,
      etag: stored.ETag,
      errorContext: "raw evidence",
      key: object.key,
    });
  } catch (error) {
    if (
      !(error instanceof S3ServiceException) ||
      error.$metadata.httpStatusCode !== 412
    ) {
      throw error;
    }
    const stored = await client.send(
      new GetObjectCommand({ Bucket: bucket, Key: object.key }),
      { abortSignal: AbortSignal.timeout(VERIFY_TIMEOUT_MS) },
    );
    if (
      stored.Body === undefined ||
      stored.ContentLength !== object.bytes.length ||
      computeSha256Digest(await stored.Body.transformToByteArray()) !==
        object.digest
    ) {
      throw new Error("Stored raw evidence failed integrity verification", {
        cause: error,
      });
    }
  }
}

/** Content-addressed immutable writes share the same uncertain-write verification. */
export async function putImmutableRawJson(
  client: S3Client | RawJsonS3Client,
  bucket: string,
  object: { key: string; digest: string; bytes: Uint8Array },
  sourceOrOptions:
    | string
    | {
        readonly source: string;
        readonly maxAttempts?: number;
        readonly baseDelayMs?: number;
      },
): Promise<void> {
  const source =
    typeof sourceOrOptions === "string"
      ? sourceOrOptions
      : sourceOrOptions.source;
  const maxAttempts =
    typeof sourceOrOptions === "string"
      ? DEFAULT_MAX_ATTEMPTS
      : (sourceOrOptions.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);
  const baseDelayMs =
    typeof sourceOrOptions === "string"
      ? DEFAULT_BASE_DELAY_MS
      : (sourceOrOptions.baseDelayMs ?? DEFAULT_BASE_DELAY_MS);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await putImmutableRawJsonOnce(client, bucket, object, source);
      return;
    } catch (error) {
      if (attempt >= maxAttempts || !isTransientStorageError(error)) {
        throw error;
      }
      const delayMs = baseDelayMs * 2 ** (attempt - 1);
      if (delayMs > 0) {
        await Bun.sleep(delayMs);
      }
    }
  }
}
