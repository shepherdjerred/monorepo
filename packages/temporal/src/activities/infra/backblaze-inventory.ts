import {
  ListObjectVersionsCommand,
  type ListObjectVersionsCommandOutput,
} from "@aws-sdk/client-s3";
import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { Gauge } from "prom-client";
import { z } from "zod";
import {
  createS3AbortSignal,
  createS3Client,
} from "@shepherdjerred/ops-clients/s3/client.ts";
import { register } from "#observability/metrics.ts";
import {
  BACKBLAZE_BUCKET_GROUPS,
  type BackblazeBucketGroup,
} from "#shared/infra/backblaze-inventory.ts";

const backblazeStorageBytes = new Gauge({
  name: "backblaze_storage_bytes",
  help: "Backblaze B2 bytes in completed current or historical file versions",
  labelNames: ["bucket", "version"] as const,
  registers: [register],
});

const backblazeVersions = new Gauge({
  name: "backblaze_file_versions",
  help: "Backblaze B2 completed file versions excluding delete markers",
  labelNames: ["bucket", "version"] as const,
  registers: [register],
});

const backblazeInventoryTimestamp = new Gauge({
  name: "backblaze_inventory_last_success_timestamp_seconds",
  help: "Unix timestamp of the last complete Backblaze B2 bucket inventory",
  labelNames: ["bucket"] as const,
  registers: [register],
});

const CountsSchema = z.object({
  currentBytes: z.number().int().nonnegative(),
  historicalBytes: z.number().int().nonnegative(),
  currentVersions: z.number().int().nonnegative(),
  historicalVersions: z.number().int().nonnegative(),
});
const VersionSchema = z.object({
  Size: z.number().int().nonnegative(),
  IsLatest: z.boolean(),
});
const CursorSchema = z.object({
  key: z.string().min(1),
  version: z.string().min(1),
});
const CheckpointSchema = z.object({
  counts: CountsSchema,
  cursor: CursorSchema.optional(),
});
const MAX_PAGES_PER_BATCH = 64;
const BATCH_BUDGET_MS = 12_000;
const REQUEST_TIMEOUT_MS = 7000;
const CredentialSchema = z.object({
  BACKBLAZE_INVENTORY_KEY_ID: z.string().min(1),
  BACKBLAZE_INVENTORY_KEY: z.string().min(1),
});

type Cursor = z.infer<typeof CursorSchema>;
type Checkpoint = z.infer<typeof CheckpointSchema>;

export async function scanBackblazeVersions(
  nextPage: (cursor?: Cursor) => Promise<ListObjectVersionsCommandOutput>,
  save: (checkpoint: Checkpoint) => void,
  shouldYield: () => boolean,
  previous?: Checkpoint,
): Promise<Checkpoint> {
  const tally = {
    currentBytes: 0,
    historicalBytes: 0,
    currentVersions: 0,
    historicalVersions: 0,
    ...previous?.counts,
  };
  let cursor = previous?.cursor;
  for (let pageNumber = 1; ; pageNumber++) {
    const page = await nextPage(cursor);
    for (const entry of page.Versions ?? []) {
      const version = VersionSchema.parse(entry);
      if (version.IsLatest) {
        tally.currentBytes += version.Size;
        tally.currentVersions++;
      } else {
        tally.historicalBytes += version.Size;
        tally.historicalVersions++;
      }
    }
    if (page.IsTruncated !== true) {
      return { counts: tally };
    }
    const next = CursorSchema.parse({
      key: page.NextKeyMarker,
      version: page.NextVersionIdMarker,
    });
    if (next.key === cursor?.key && next.version === cursor.version) {
      throw new Error("Backblaze version listing did not advance");
    }
    cursor = next;
    const checkpoint = { counts: { ...tally }, cursor };
    save(checkpoint);
    if (pageNumber >= MAX_PAGES_PER_BATCH || shouldYield()) {
      return checkpoint;
    }
  }
}

export const backblazeInventoryActivities = {
  async collectBackblazeBucketBatch(
    group: BackblazeBucketGroup,
    bucket: string,
    previous?: Checkpoint,
  ): Promise<Checkpoint | null> {
    if (!BACKBLAZE_BUCKET_GROUPS[group].some((name) => name === bucket)) {
      throw new Error("Invalid Backblaze inventory bucket");
    }
    const credentials = CredentialSchema.parse(Bun.env);
    const context = Context.current();
    const checkpoint: unknown = context.info.heartbeatDetails;
    const started = performance.now();
    const s3 = createS3Client({
      endpoint: "https://s3.us-west-004.backblazeb2.com",
      region: "us-west-004",
      forcePathStyle: true,
      credentials: {
        accessKeyId: credentials.BACKBLAZE_INVENTORY_KEY_ID,
        secretAccessKey: credentials.BACKBLAZE_INVENTORY_KEY,
      },
    });

    try {
      const result = await scanBackblazeVersions(
        async (cursor) => {
          try {
            return await s3.send(
              new ListObjectVersionsCommand({
                Bucket: bucket,
                MaxKeys: 1000,
                KeyMarker: cursor?.key,
                VersionIdMarker: cursor?.version,
              }),
              {
                abortSignal: createS3AbortSignal(
                  REQUEST_TIMEOUT_MS,
                  context.cancellationSignal,
                ),
              },
            );
          } catch (error) {
            context.cancellationSignal.throwIfAborted();
            // A provider error can include the request URL and object key.
            const type = error instanceof Error ? error.name : "UnknownError";
            throw ApplicationFailure.retryable(
              `Backblaze version listing failed for ${bucket} (${type})`,
              "BackblazeInventoryRequestFailed",
            );
          }
        },
        (latest) => {
          context.heartbeat(latest);
        },
        () => performance.now() - started >= BATCH_BUDGET_MS,
        CheckpointSchema.optional().parse(checkpoint ?? previous),
      );
      if (result.cursor !== undefined) return result;
      const { counts } = result;
      const current = { bucket, version: "current" };
      const historical = { bucket, version: "historical" };
      backblazeStorageBytes.set(current, counts.currentBytes);
      backblazeStorageBytes.set(historical, counts.historicalBytes);
      backblazeVersions.set(current, counts.currentVersions);
      backblazeVersions.set(historical, counts.historicalVersions);
      backblazeInventoryTimestamp.set({ bucket }, Date.now() / 1000);
      return null;
    } finally {
      s3.destroy();
    }
  },
};
