import {
  GetObjectCommand,
  NoSuchKey,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import {
  RenovateCandidateEnrichmentSchema,
  type RenovateCandidateEnrichment,
} from "@shepherdjerred/ops-model/facets.ts";
import type { RenovateRankingSnapshot } from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { z } from "zod";

const ROOT = "renovate-deltas/v2";
export const RENOVATE_DELTA_LATEST_INDEX_KEY = `${ROOT}/latest-index.json`;
const CachedEnrichmentSchema = z.object({
  key: z.string(),
  checkedAt: z.iso.datetime(),
  summary: RenovateCandidateEnrichmentSchema,
});
export type CachedEnrichment = z.infer<typeof CachedEnrichmentSchema>;
export const RenovateDeltaIndexSchema = z.object({
  baseSha: z.string().regex(/^[a-f0-9]{40}$/u),
  scannedAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  byCandidate: z.record(z.string(), z.array(CachedEnrichmentSchema)),
});
export type RenovateDeltaIndex = z.infer<typeof RenovateDeltaIndexSchema>;

export type S3ObjectSender = {
  readonly send: (command: GetObjectCommand | PutObjectCommand) => Promise<{
    readonly ETag?: string | undefined;
    readonly Body?:
      | { readonly transformToString: () => Promise<string> }
      | undefined;
  }>;
};

export type RenovateDeltaStore = {
  readonly getItem: (cacheKey: string) => Promise<CachedEnrichment | undefined>;
  readonly putItem: (item: CachedEnrichment) => Promise<CachedEnrichment>;
  readonly getLatestIndex: () => Promise<RenovateDeltaIndex | undefined>;
  readonly putLatestIndex: (index: RenovateDeltaIndex) => Promise<void>;
};

export function renovateDeltaItemKey(cacheKey: string): string {
  return `${ROOT}/items/${cacheKey}.json`;
}

function requiredEnv(
  name: string,
  env: Readonly<Record<string, string | undefined>>,
): string {
  const value = env[name];
  if (value === undefined || value === "") {
    throw new Error(`${name} is required`);
  }
  return value;
}

export function createSeaweedS3Client(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): { client: S3Client; bucket: string } {
  const sessionToken = env["AWS_SESSION_TOKEN"];
  return {
    client: new S3Client({
      endpoint: requiredEnv("S3_ENDPOINT", env),
      region: env["S3_REGION"] ?? "us-east-1",
      forcePathStyle: (env["S3_FORCE_PATH_STYLE"] ?? "true") === "true",
      credentials: {
        accessKeyId: requiredEnv("AWS_ACCESS_KEY_ID", env),
        secretAccessKey: requiredEnv("AWS_SECRET_ACCESS_KEY", env),
        ...(sessionToken === undefined || sessionToken === ""
          ? {}
          : { sessionToken }),
      },
    }),
    bucket: env["REPORT_RECEIPT_BUCKET"] ?? "llm-archive",
  };
}

function isS3NotFound(error: unknown): boolean {
  return (
    error instanceof NoSuchKey ||
    (error instanceof S3ServiceException &&
      error.$metadata.httpStatusCode === 404)
  );
}

async function readJsonFromS3<T extends z.ZodType>(
  client: S3ObjectSender,
  bucket: string,
  key: string,
  schema: T,
): Promise<{ value: z.infer<T>; etag?: string | undefined } | undefined> {
  try {
    const response = await client.send(
      new GetObjectCommand({ Bucket: bucket, Key: key }),
    );
    if (response.Body === undefined) {
      return undefined;
    }
    const raw = await response.Body.transformToString();
    return { value: schema.parse(JSON.parse(raw)), etag: response.ETag };
  } catch (error: unknown) {
    if (isS3NotFound(error)) {
      return undefined;
    }
    throw error;
  }
}

function carryCompletedItems(
  index: RenovateDeltaIndex,
  current: RenovateDeltaIndex | undefined,
): RenovateDeltaIndex {
  if (
    current?.scannedAt !== index.scannedAt ||
    current.baseSha !== index.baseSha
  ) {
    return index;
  }
  const byCandidate: Record<string, CachedEnrichment[]> = {};
  for (const [id, entries] of Object.entries(index.byCandidate)) {
    const existing = new Map(
      current.byCandidate[id]?.map((item) => [item.key, item]),
    );
    byCandidate[id] = entries.map((entry) => {
      const previous = existing.get(entry.key);
      return previous === undefined ||
        previous.summary.state === "pending" ||
        (entry.summary.state !== "pending" &&
          previous.checkedAt <= entry.checkedAt)
        ? entry
        : previous;
    });
  }
  return { ...index, byCandidate };
}

export function createS3RenovateDeltaStore(options?: {
  readonly client?: S3ObjectSender;
  readonly bucket?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
}): RenovateDeltaStore {
  const configured: { client: S3ObjectSender; bucket: string } =
    options?.client === undefined
      ? createSeaweedS3Client(options?.env ?? Bun.env)
      : {
          client: options.client,
          bucket:
            options.bucket ??
            options.env?.["REPORT_RECEIPT_BUCKET"] ??
            Bun.env["REPORT_RECEIPT_BUCKET"] ??
            "llm-archive",
        };

  return {
    async getItem(cacheKey: string) {
      const result = await readJsonFromS3(
        configured.client,
        configured.bucket,
        renovateDeltaItemKey(cacheKey),
        CachedEnrichmentSchema,
      );
      if (result !== undefined && result.value.key !== cacheKey) {
        throw new Error(
          "Renovate enrichment cache value is stored under the wrong key",
        );
      }
      return result?.value;
    },
    async putItem(item) {
      const validated = CachedEnrichmentSchema.parse(item);
      const key = renovateDeltaItemKey(validated.key);
      const previous = await readJsonFromS3(
        configured.client,
        configured.bucket,
        key,
        CachedEnrichmentSchema,
      );
      if (
        previous?.value.summary.state === "complete" ||
        (previous !== undefined &&
          previous.value.checkedAt >= validated.checkedAt)
      ) {
        return previous.value;
      }
      if (previous !== undefined && previous.etag === undefined) {
        throw new Error("Renovate enrichment item is missing its ETag");
      }
      await configured.client.send(
        new PutObjectCommand({
          Bucket: configured.bucket,
          Key: key,
          Body: JSON.stringify(validated),
          ContentType: "application/json",
          ...(previous?.etag === undefined
            ? { IfNoneMatch: "*" }
            : { IfMatch: previous.etag }),
        }),
      );
      return validated;
    },
    async getLatestIndex() {
      const result = await readJsonFromS3(
        configured.client,
        configured.bucket,
        RENOVATE_DELTA_LATEST_INDEX_KEY,
        RenovateDeltaIndexSchema,
      );
      return result?.value;
    },
    async putLatestIndex(index: RenovateDeltaIndex) {
      const validated = RenovateDeltaIndexSchema.parse(index);
      const current = await readJsonFromS3(
        configured.client,
        configured.bucket,
        RENOVATE_DELTA_LATEST_INDEX_KEY,
        RenovateDeltaIndexSchema,
      );
      if (
        current !== undefined &&
        (current.value.scannedAt > index.scannedAt ||
          (current.value.scannedAt === index.scannedAt &&
            current.value.updatedAt > index.updatedAt))
      ) {
        return;
      }
      if (current !== undefined && current.etag === undefined) {
        throw new Error("Renovate enrichment index is missing its ETag");
      }
      await configured.client.send(
        new PutObjectCommand({
          Bucket: configured.bucket,
          Key: RENOVATE_DELTA_LATEST_INDEX_KEY,
          Body: JSON.stringify(carryCompletedItems(validated, current?.value)),
          ContentType: "application/json",
          ...(current?.etag === undefined
            ? { IfNoneMatch: "*" }
            : { IfMatch: current.etag }),
        }),
      );
    },
  };
}

export async function readLatestRenovateEnrichment(
  snapshot: RenovateRankingSnapshot,
  store?: Pick<RenovateDeltaStore, "getLatestIndex">,
): Promise<Record<string, RenovateCandidateEnrichment[]>> {
  if (store === undefined && Bun.env["S3_ENDPOINT"] === undefined) return {};
  const index = await (store ?? createS3RenovateDeltaStore()).getLatestIndex();
  if (
    index?.baseSha !== snapshot.baseSha ||
    index.scannedAt !== snapshot.scannedAt
  ) {
    return {};
  }
  const summaries: Record<string, RenovateCandidateEnrichment[]> = {};
  for (const { id } of snapshot.candidates) {
    const entries = index.byCandidate[id];
    if (entries !== undefined) {
      summaries[id] = entries.map((entry) => entry.summary);
    }
  }
  return summaries;
}
