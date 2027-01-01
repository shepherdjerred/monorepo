import { S3Client, type S3ClientConfig } from "@aws-sdk/client-s3";

export const DEFAULT_S3_REGION = "us-east-1";
export const DEFAULT_S3_CONNECTION_TIMEOUT_MS = 3000;
export const DEFAULT_S3_REQUEST_TIMEOUT_MS = 15_000;

export type S3ClientEnv = Readonly<Record<string, string | undefined>>;

export type CreateS3ClientOptions = {
  readonly endpoint?: string | undefined;
  readonly region?: string | undefined;
  readonly forcePathStyle?: boolean | undefined;
  readonly credentials?: S3ClientConfig["credentials"];
  readonly requestChecksumCalculation?: S3ClientConfig["requestChecksumCalculation"];
  readonly responseChecksumValidation?: S3ClientConfig["responseChecksumValidation"];
  readonly maxAttempts?: S3ClientConfig["maxAttempts"];
  readonly connectionTimeoutMs?: number | undefined;
  readonly requestTimeoutMs?: number | undefined;
  readonly requestHandler?: S3ClientConfig["requestHandler"];
};

/**
 * Canonical S3Client factory for `@shepherdjerred/temporal`.
 *
 * Defaults to `forcePathStyle: true` (required for SeaweedFS and S3-compatible
 * endpoints), region `"us-east-1"`, and bounded HTTP connection/request timeouts
 * so a blackholed endpoint fails fast instead of hanging an activity.
 */
export function createS3Client(options: CreateS3ClientOptions = {}): S3Client {
  const {
    endpoint,
    region = DEFAULT_S3_REGION,
    forcePathStyle = true,
    credentials,
    requestChecksumCalculation,
    responseChecksumValidation,
    maxAttempts,
    connectionTimeoutMs = DEFAULT_S3_CONNECTION_TIMEOUT_MS,
    requestTimeoutMs = DEFAULT_S3_REQUEST_TIMEOUT_MS,
    requestHandler,
  } = options;

  return new S3Client({
    ...(endpoint === undefined ? {} : { endpoint }),
    region,
    forcePathStyle,
    ...(credentials === undefined ? {} : { credentials }),
    ...(requestChecksumCalculation === undefined
      ? {}
      : { requestChecksumCalculation }),
    ...(responseChecksumValidation === undefined
      ? {}
      : { responseChecksumValidation }),
    ...(maxAttempts === undefined ? {} : { maxAttempts }),
    requestHandler: requestHandler ?? {
      connectionTimeout: connectionTimeoutMs,
      requestTimeout: requestTimeoutMs,
    },
  });
}

/**
 * Compose a bounded `AbortSignal` for an S3 SDK `.send(...)` call, optionally
 * linked to an activity cancellation signal.
 */
export function createS3AbortSignal(
  timeoutMs: number = DEFAULT_S3_REQUEST_TIMEOUT_MS,
  parentSignal?: AbortSignal,
): AbortSignal {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  return parentSignal === undefined
    ? timeoutSignal
    : AbortSignal.any([parentSignal, timeoutSignal]);
}

function readTrimmedEnv(env: S3ClientEnv, name: string): string | undefined {
  const value = env[name]?.trim();
  return value === undefined || value === "" ? undefined : value;
}

function requireTrimmedEnv(
  env: S3ClientEnv,
  name: string,
  purpose?: string,
): string {
  const value = readTrimmedEnv(env, name);
  if (value === undefined) {
    throw new Error(
      purpose === undefined
        ? `${name} is required`
        : `${name} is required for ${purpose}`,
    );
  }
  return value;
}

export type CreateSeaweedS3ClientOptions = {
  readonly purpose?: string | undefined;
  readonly forcePathStyle?: boolean | undefined;
  readonly requestChecksumCalculation?: S3ClientConfig["requestChecksumCalculation"];
  readonly responseChecksumValidation?: S3ClientConfig["responseChecksumValidation"];
};

/**
 * Build an `S3Client` for the worker's shared SeaweedFS identity (`S3_ENDPOINT`,
 * `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, optional `AWS_SESSION_TOKEN`,
 * `S3_REGION`, and `S3_FORCE_PATH_STYLE`). Throws loudly if required variables
 * are missing or blank.
 */
export function createSeaweedS3ClientFromEnv(
  env: S3ClientEnv,
  options: CreateSeaweedS3ClientOptions = {},
): S3Client {
  const endpoint = requireTrimmedEnv(env, "S3_ENDPOINT", options.purpose);
  const accessKeyId = requireTrimmedEnv(
    env,
    "AWS_ACCESS_KEY_ID",
    options.purpose,
  );
  const secretAccessKey = requireTrimmedEnv(
    env,
    "AWS_SECRET_ACCESS_KEY",
    options.purpose,
  );
  const sessionToken = readTrimmedEnv(env, "AWS_SESSION_TOKEN");
  const region = readTrimmedEnv(env, "S3_REGION") ?? DEFAULT_S3_REGION;
  const forcePathStyle =
    options.forcePathStyle ??
    (readTrimmedEnv(env, "S3_FORCE_PATH_STYLE") ?? "true") === "true";

  return createS3Client({
    endpoint,
    region,
    forcePathStyle,
    credentials:
      sessionToken === undefined
        ? { accessKeyId, secretAccessKey }
        : { accessKeyId, secretAccessKey, sessionToken },
    requestChecksumCalculation: options.requestChecksumCalculation,
    responseChecksumValidation: options.responseChecksumValidation,
  });
}

/**
 * Build an `S3Client` for the worker's shared SeaweedFS identity when all
 * required environment variables are present, or return `undefined` when S3
 * storage is unconfigured.
 */
export function createOptionalSeaweedS3Client(
  env: S3ClientEnv,
): S3Client | undefined {
  if (
    readTrimmedEnv(env, "S3_ENDPOINT") === undefined ||
    readTrimmedEnv(env, "AWS_ACCESS_KEY_ID") === undefined ||
    readTrimmedEnv(env, "AWS_SECRET_ACCESS_KEY") === undefined
  ) {
    return undefined;
  }
  return createSeaweedS3ClientFromEnv(env);
}
