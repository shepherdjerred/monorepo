import { z } from "zod";

/**
 * Failure classes of a Test Engine upload. `unexpected` is a defect in the
 * uploader itself, not in what it talked to or read.
 */
export type TestEngineFailureKind =
  | "authentication"
  | "authorization"
  | "network"
  | "server response"
  | "invalid data"
  | "unexpected";

const MAX_ERROR_BODY_BYTES = 4096;

/** S3 error codes that mean the credential itself was refused. */
const S3_AUTHENTICATION_CODES: ReadonlySet<string> = new Set([
  "AuthorizationHeaderMalformed",
  "ExpiredToken",
  "InvalidAccessKeyId",
  "InvalidToken",
  "RequestTimeTooSkewed",
  "SignatureDoesNotMatch",
]);

/** Other S3 error codes worth naming. A code outside both sets is not logged. */
const S3_OTHER_CODES: ReadonlySet<string> = new Set([
  "AccessDenied",
  "EntityTooLarge",
  "InternalError",
  "NoSuchBucket",
  "RequestTimeout",
  "ServiceUnavailable",
  "SlowDown",
]);

const ErrorCodeSchema = z.object({
  // Runtime and errno codes such as ECONNREFUSED or ConnectionRefused.
  code: z.string().regex(/^[A-Za-z_]{2,40}$/u),
});

/**
 * An upload failure whose `detail` is safe to log. Build it only from fixed
 * text, status numbers, and recognized codes: never from a caught message, a
 * URL, a header, or a response body, any of which can carry a credential.
 */
export class TestEngineUploadError extends Error {
  readonly kind: TestEngineFailureKind;
  readonly detail: string;

  constructor(kind: TestEngineFailureKind, detail: string) {
    super(`${kind}: ${detail}`);
    this.name = "TestEngineUploadError";
    this.kind = kind;
    this.detail = detail;
  }
}

function errorCode(error: unknown): string | undefined {
  const parsed = ErrorCodeSchema.safeParse(error);
  return parsed.success ? parsed.data.code : undefined;
}

/** A URL that does not parse is bad configuration: no request was sent. */
function malformedUrlFailure(
  code: string | undefined,
): TestEngineUploadError | undefined {
  return code === "ERR_INVALID_URL"
    ? new TestEngineUploadError("invalid data", `malformed URL (${code})`)
    : undefined;
}

function requestFailure(error: unknown): TestEngineUploadError {
  if (error instanceof Error && error.name === "TimeoutError") {
    return new TestEngineUploadError("network", "request timed out");
  }
  const code = errorCode(error);
  return (
    malformedUrlFailure(code) ??
    new TestEngineUploadError("network", code ?? "no response received")
  );
}

/** Await a `fetch` or a body read, classifying a rejection. */
export async function receiveResponse<T>(pending: Promise<T>): Promise<T> {
  try {
    return await pending;
  } catch (error) {
    throw requestFailure(error);
  }
}

/**
 * Release a response body nobody reads. `cancel()` rejects when the stream has
 * already failed, and that must not replace what the status says happened.
 */
export async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // The status already says whether the request was accepted.
  }
}

/** The start of a response body, or what arrived before the stream failed. */
async function readBodyStart(response: Response): Promise<string> {
  const stream: ReadableStream<Uint8Array> | null = response.body;
  if (stream === null) return "";
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  try {
    while (bytes < MAX_ERROR_BODY_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value.subarray(0, MAX_ERROR_BODY_BYTES - bytes), {
        stream: true,
      });
      bytes += value.byteLength;
    }
    await reader.cancel();
  } catch {
    // The status already classifies the failure; the code only refines it.
  }
  return text;
}

function httpFailure(status: number, code?: string): TestEngineUploadError {
  const detail = `HTTP ${status.toString()}${code === undefined ? "" : ` ${code}`}`;
  if (
    status === 401 ||
    (code !== undefined && S3_AUTHENTICATION_CODES.has(code))
  ) {
    return new TestEngineUploadError("authentication", detail);
  }
  return new TestEngineUploadError(
    status === 403 ? "authorization" : "server response",
    detail,
  );
}

/**
 * Classify a non-2xx S3 response. S3 answers both a bad credential and a
 * missing grant with 403, so only the body's `<Code>` tells them apart. The
 * body is read to a bound and nothing but a recognized code leaves here.
 */
export async function s3ResponseFailure(
  response: Response,
): Promise<TestEngineUploadError> {
  const code = /<Code>([A-Za-z]+)<\/Code>/u.exec(
    await readBodyStart(response),
  )?.[1];
  return httpFailure(
    response.status,
    code !== undefined &&
      (S3_AUTHENTICATION_CODES.has(code) || S3_OTHER_CODES.has(code))
      ? code
      : undefined,
  );
}

/** Classify a non-2xx ingest response. The API rejects a bad payload with 400. */
export function ingestResponseFailure(status: number): TestEngineUploadError {
  return status === 400
    ? new TestEngineUploadError("invalid data", "HTTP 400")
    : httpFailure(status);
}

function classify(error: unknown): TestEngineUploadError {
  if (error instanceof TestEngineUploadError) return error;
  if (error instanceof z.ZodError) {
    // Field positions only. Issue messages can quote the rejected value.
    const fields = error.issues
      .slice(0, 3)
      .map((issue) => issue.path.map(String).join(".") || "(root)");
    return new TestEngineUploadError(
      "invalid data",
      `schema rejected ${fields.join(", ")}`,
    );
  }
  const code = errorCode(error);
  const malformedUrl = malformedUrlFailure(code);
  if (malformedUrl !== undefined) return malformedUrl;
  if (code !== undefined && /^E[A-Z]+$/u.test(code)) {
    return new TestEngineUploadError(
      "invalid data",
      `report file unreadable (${code})`,
    );
  }
  return new TestEngineUploadError("unexpected", "uploader error");
}

/** One log line: the layer that failed, the failure class, and why. */
export function logTestEngineFailure(layer: string, error: unknown): void {
  const { kind, detail } = classify(error);
  console.error(`Test Engine ${layer} failed: ${kind} (${detail}); continuing`);
}
