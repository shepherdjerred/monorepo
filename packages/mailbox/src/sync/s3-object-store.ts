import {
  createSignedS3Request,
  type SignedS3RequestConfig,
} from "@shepherdjerred/s3-signed-request";
import type { RawEmailObjectStore } from "./store-types.ts";

export type S3FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type S3RawEmailObjectStoreConfig = Omit<
  SignedS3RequestConfig,
  "forcePathStyle"
> & {
  readonly forcePathStyle?: boolean;
  readonly fetchImpl?: S3FetchLike;
};

export const NOOP_RAW_EMAIL_OBJECT_STORE: RawEmailObjectStore = {
  putRawEmail: () => Promise.resolve(),
  getRawEmail: () => Promise.resolve(undefined),
};

export class S3RawEmailObjectStore implements RawEmailObjectStore {
  private readonly config: SignedS3RequestConfig;
  private readonly fetchImpl: S3FetchLike;

  constructor(config: S3RawEmailObjectStoreConfig) {
    this.config = {
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      endpoint: config.endpoint,
      bucket: config.bucket,
      region: config.region,
      forcePathStyle: config.forcePathStyle ?? true,
    };
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  async putRawEmail(key: string, bytes: Uint8Array): Promise<void> {
    const signed = createSignedS3Request(this.config, {
      method: "PUT",
      key,
      body: bytes,
      contentType: "message/rfc822",
    });
    const response = await this.fetchImpl(signed.url, {
      method: signed.method,
      headers: signed.headers,
      body: bytes,
    });
    if (!response.ok) {
      throw new Error(
        `S3 PUT ${key} failed with status ${String(response.status)}`,
      );
    }
  }

  async getRawEmail(key: string): Promise<Uint8Array | undefined> {
    const signed = createSignedS3Request(this.config, {
      method: "GET",
      key,
    });
    const response = await this.fetchImpl(signed.url, {
      method: signed.method,
      headers: signed.headers,
    });
    if (response.status === 404) {
      return undefined;
    }
    if (!response.ok) {
      throw new Error(
        `S3 GET ${key} failed with status ${String(response.status)}`,
      );
    }
    return new Uint8Array(await response.arrayBuffer());
  }
}

function nonEmpty(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed !== undefined && trimmed.length > 0 ? trimmed : undefined;
}

export function createRawEmailObjectStoreFromEnv(
  env: Readonly<Record<string, string | undefined>>,
  fetchImpl?: S3FetchLike,
): RawEmailObjectStore {
  const endpoint = nonEmpty(env["S3_ENDPOINT"]);
  const bucket = nonEmpty(env["S3_BUCKET"]);
  const accessKeyId =
    nonEmpty(env["S3_ACCESS_KEY_ID"]) ?? nonEmpty(env["AWS_ACCESS_KEY_ID"]);
  const secretAccessKey =
    nonEmpty(env["S3_SECRET_ACCESS_KEY"]) ??
    nonEmpty(env["AWS_SECRET_ACCESS_KEY"]);
  if (
    endpoint === undefined ||
    bucket === undefined ||
    accessKeyId === undefined ||
    secretAccessKey === undefined
  ) {
    return NOOP_RAW_EMAIL_OBJECT_STORE;
  }
  return new S3RawEmailObjectStore({
    endpoint,
    bucket,
    accessKeyId,
    secretAccessKey,
    region:
      nonEmpty(env["S3_REGION"]) ?? nonEmpty(env["AWS_REGION"]) ?? "us-east-1",
    forcePathStyle: true,
    ...(fetchImpl === undefined ? {} : { fetchImpl }),
  });
}
