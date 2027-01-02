import { createSignedS3Request } from "@shepherdjerred/s3-signed-request";

export type GlitterContextFetch = (request: Request) => Promise<Response>;

export type S3StoreConfig = {
  endpoint: string;
  bucket: string;
  prefix?: string | undefined;
  region?: string | undefined;
  accessKeyId: string;
  secretAccessKey: string;
  sessionToken?: string | undefined;
  forcePathStyle?: boolean | undefined;
  fetch?: GlitterContextFetch | undefined;
  signal?: AbortSignal | undefined;
};

export type S3ObjectStore = {
  getObjectBytes: (key: string) => Promise<Uint8Array | undefined>;
  putObjectBytes?: (
    key: string,
    body: Uint8Array,
    contentType: string,
  ) => Promise<void>;
};

function firstNonEmptyEnv(
  env: Record<string, string | undefined>,
  keys: readonly string[],
): string | undefined {
  for (const key of keys) {
    const value = env[key];
    if (value !== undefined && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

export function resolveEnvS3Config(
  env: Record<string, string | undefined>,
  defaults: {
    endpoint: string;
    bucket: string;
    prefix: string;
    region: string;
  },
): S3StoreConfig {
  const endpoint =
    firstNonEmptyEnv(env, [
      "GLITTER_CONTEXT_S3_ENDPOINT",
      "DISCORD_ARCHIVE_S3_ENDPOINT",
      "AWS_ENDPOINT_URL",
    ]) ?? defaults.endpoint;
  const bucket =
    firstNonEmptyEnv(env, [
      "GLITTER_CONTEXT_S3_BUCKET",
      "GLITTER_CORPUS_S3_BUCKET",
    ]) ?? defaults.bucket;
  const prefix =
    firstNonEmptyEnv(env, ["GLITTER_CONTEXT_S3_PREFIX"]) ?? defaults.prefix;
  const region =
    firstNonEmptyEnv(env, [
      "GLITTER_CONTEXT_S3_REGION",
      "DISCORD_ARCHIVE_S3_REGION",
      "AWS_REGION",
      "AWS_DEFAULT_REGION",
    ]) ?? defaults.region;
  const accessKeyId = firstNonEmptyEnv(env, [
    "GLITTER_CONTEXT_S3_ACCESS_KEY_ID",
    "DISCORD_ARCHIVE_S3_ACCESS_KEY_ID",
    "AWS_ACCESS_KEY_ID",
  ]);
  const secretAccessKey = firstNonEmptyEnv(env, [
    "GLITTER_CONTEXT_S3_SECRET_ACCESS_KEY",
    "DISCORD_ARCHIVE_S3_SECRET_ACCESS_KEY",
    "AWS_SECRET_ACCESS_KEY",
  ]);
  const sessionToken = firstNonEmptyEnv(env, [
    "GLITTER_CONTEXT_S3_SESSION_TOKEN",
    "AWS_SESSION_TOKEN",
  ]);

  if (accessKeyId === undefined || secretAccessKey === undefined) {
    throw new Error(
      "Missing Glitter context S3 credentials: set GLITTER_CONTEXT_S3_ACCESS_KEY_ID/GLITTER_CONTEXT_S3_SECRET_ACCESS_KEY, DISCORD_ARCHIVE_S3_ACCESS_KEY_ID/DISCORD_ARCHIVE_S3_SECRET_ACCESS_KEY, or AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY",
    );
  }

  return {
    endpoint,
    bucket,
    prefix,
    region,
    accessKeyId,
    secretAccessKey,
    ...(sessionToken === undefined ? {} : { sessionToken }),
    forcePathStyle: true,
  };
}

export function createSignedStore(
  config: S3StoreConfig,
  defaultRegion: string,
): S3ObjectStore {
  const httpFetch: GlitterContextFetch =
    config.fetch ??
    ((request) =>
      fetch(request, {
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(30_000)]),
      }));
  const signedConfig = {
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    sessionToken: config.sessionToken,
    endpoint: config.endpoint,
    bucket: config.bucket,
    region: config.region ?? defaultRegion,
    forcePathStyle: config.forcePathStyle ?? true,
  };

  return {
    getObjectBytes: async (key: string): Promise<Uint8Array | undefined> => {
      const request = createSignedS3Request(signedConfig, {
        method: "GET",
        key,
        ...(config.signal === undefined ? {} : { signal: config.signal }),
      });
      const response = await httpFetch(request);
      if (response.status === 404) {
        await response.body?.cancel();
        return undefined;
      }
      if (!response.ok) {
        const body = await response.text();
        throw new Error(
          `Failed to read s3://${config.bucket}/${key} (HTTP ${String(response.status)}): ${body}`,
        );
      }
      return new Uint8Array(await response.arrayBuffer());
    },
    putObjectBytes: async (
      key: string,
      body: Uint8Array,
      contentType: string,
    ): Promise<void> => {
      const request = createSignedS3Request(signedConfig, {
        method: "PUT",
        key,
        body,
        contentType,
        ...(config.signal === undefined ? {} : { signal: config.signal }),
      });
      const response = await httpFetch(request);
      if (!response.ok) {
        const text = await response.text();
        throw new Error(
          `Failed to write s3://${config.bucket}/${key} (HTTP ${String(response.status)}): ${text}`,
        );
      }
    },
  };
}
