import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  type S3Client,
} from "@aws-sdk/client-s3";
import { createS3Client } from "@shepherdjerred/ops-clients/s3/client.ts";
import type { GuildProfile } from "#shared/discord-archive/guild-profile-registry.ts";
import { sha256 } from "#shared/discord-archive/discord-archive-projection.ts";
import { parseS3ErrorShape } from "#shared/infra/s3.ts";

export type CorpusStoreName = "seaweedfs";

export type CorpusStore = {
  name: CorpusStoreName;
  /** Bounded metric label: the guild profile key, or `shared` for coordination. */
  guild: string;
  bucket: string;
  client: S3Client;
};

export function isNotFoundError(error: unknown): boolean {
  const shape = parseS3ErrorShape(error);
  return (
    shape !== undefined &&
    (shape.name === "NotFound" ||
      shape.name === "NoSuchKey" ||
      shape.$metadata?.httpStatusCode === 404)
  );
}

export function isPreconditionFailedError(error: unknown): boolean {
  const shape = parseS3ErrorShape(error);
  return (
    shape !== undefined &&
    (shape.name === "PreconditionFailed" ||
      shape.$metadata?.httpStatusCode === 409 ||
      shape.$metadata?.httpStatusCode === 412)
  );
}

function requireEnv(name: string): string {
  const value = Bun.env[name];
  if (value === undefined || value === "") {
    throw new Error(`${name} is required for the Discord archive`);
  }
  return value;
}

function createStore(input: {
  name: CorpusStoreName;
  guild: string;
  endpoint: string;
  bucket: string;
  accessKeyId: string;
  secretAccessKey: string;
  region: string;
  forcePathStyle: boolean;
}): CorpusStore {
  return {
    name: input.name,
    guild: input.guild,
    bucket: input.bucket,
    client: createS3Client({
      endpoint: input.endpoint,
      region: input.region,
      forcePathStyle: input.forcePathStyle,
      credentials: {
        accessKeyId: input.accessKeyId,
        secretAccessKey: input.secretAccessKey,
      },
    }),
  };
}

/** Shared environment variable naming the protected `discord-archive` bucket. */
export const DISCORD_ARCHIVE_BUCKET_ENV = "DISCORD_ARCHIVE_S3_BUCKET";

/**
 * Endpoint and credentials are shared by every guild; only the bucket differs.
 * Guilds may live in their own bucket (Glitter keeps its original one) while
 * request-rate coordination always lives in the shared `discord-archive`
 * bucket.
 */
function createStoreForBucketEnv(
  bucketEnv: string,
  guild: string,
): CorpusStore {
  return createStore({
    name: "seaweedfs",
    guild,
    endpoint: requireEnv("DISCORD_ARCHIVE_S3_ENDPOINT"),
    bucket: requireEnv(bucketEnv),
    accessKeyId: requireEnv("DISCORD_ARCHIVE_S3_ACCESS_KEY_ID"),
    secretAccessKey: requireEnv("DISCORD_ARCHIVE_S3_SECRET_ACCESS_KEY"),
    region: Bun.env["DISCORD_ARCHIVE_S3_REGION"] ?? "us-east-1",
    forcePathStyle: true,
  });
}

/** The object store holding one guild's snapshots, pages and projections. */
export function createArchiveStore(profile: GuildProfile): CorpusStore {
  return createStoreForBucketEnv(profile.bucketEnv, profile.key);
}

/** The shared bucket holding cross-guild coordination state (rate-limit leases). */
export function createCoordinationStoreFromEnv(): CorpusStore {
  return createStoreForBucketEnv(DISCORD_ARCHIVE_BUCKET_ENV, "shared");
}

export async function getObjectBytes(
  store: CorpusStore,
  key: string,
): Promise<Uint8Array | undefined> {
  try {
    const response = await store.client.send(
      new GetObjectCommand({ Bucket: store.bucket, Key: key }),
    );
    if (response.Body === undefined) {
      throw new Error(
        `${store.name} returned an empty body for s3://${store.bucket}/${key}`,
      );
    }
    return await response.Body.transformToByteArray();
  } catch (error: unknown) {
    if (isNotFoundError(error)) {
      return undefined;
    }
    throw error;
  }
}

export async function objectEtag(
  store: CorpusStore,
  key: string,
): Promise<string | undefined> {
  try {
    const response = await store.client.send(
      new HeadObjectCommand({ Bucket: store.bucket, Key: key }),
    );
    return response.ETag;
  } catch (error: unknown) {
    if (isNotFoundError(error)) {
      return undefined;
    }
    throw error;
  }
}

export async function putMutableJson(
  store: CorpusStore,
  key: string,
  value: unknown,
  expectedEtag: string | undefined,
): Promise<void> {
  const body = new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);
  await store.client.send(
    new PutObjectCommand({
      Bucket: store.bucket,
      Key: key,
      Body: body,
      ContentType: "application/json",
      Metadata: { sha256: sha256(body) },
      ...(expectedEtag === undefined
        ? { IfNoneMatch: "*" }
        : { IfMatch: expectedEtag }),
    }),
  );
}
