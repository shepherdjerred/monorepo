import {
  ListObjectVersionsCommand,
  S3Client,
  type ListObjectVersionsCommandOutput,
} from "@aws-sdk/client-s3";
import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import { z } from "zod";
import {
  backblazeInventoryTimestamp,
  backblazeStorageBytes,
  backblazeVersions,
} from "#observability/object-storage/backblaze.ts";
import {
  BACKBLAZE_BUCKET_GROUPS,
  type BackblazeBucketGroup,
} from "#shared/infra/backblaze-inventory.ts";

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
const CredentialSchema = z.object({
  BACKBLAZE_INVENTORY_KEY_ID: z.string().min(1),
  BACKBLAZE_INVENTORY_KEY: z.string().min(1),
});

type Cursor = z.infer<typeof CursorSchema>;
type Checkpoint = z.infer<typeof CheckpointSchema>;

export async function scanBackblazeVersions(
  nextPage: (cursor?: Cursor) => Promise<ListObjectVersionsCommandOutput>,
  save: (checkpoint: Checkpoint) => void,
  previous?: Checkpoint,
) {
  const counts = previous?.counts ?? {
    currentBytes: 0,
    historicalBytes: 0,
    currentVersions: 0,
    historicalVersions: 0,
  };
  let cursor = previous?.cursor;
  for (;;) {
    const page = await nextPage(cursor);
    for (const entry of page.Versions ?? []) {
      const version = VersionSchema.parse(entry);
      if (version.IsLatest) {
        counts.currentBytes += version.Size;
        counts.currentVersions++;
      } else {
        counts.historicalBytes += version.Size;
        counts.historicalVersions++;
      }
    }
    if (page.IsTruncated !== true) {
      return counts;
    }
    const next = CursorSchema.parse({
      key: page.NextKeyMarker,
      version: page.NextVersionIdMarker,
    });
    if (next.key === cursor?.key && next.version === cursor.version) {
      throw new Error("Backblaze version listing did not advance");
    }
    cursor = next;
    save({ counts: { ...counts }, cursor });
  }
}

export const backblazeInventoryActivities = {
  async collectBackblazeBucket(
    group: BackblazeBucketGroup,
    bucket: string,
  ): Promise<void> {
    if (!BACKBLAZE_BUCKET_GROUPS[group].some((name) => name === bucket)) {
      throw new Error("Invalid Backblaze inventory bucket");
    }
    const credentials = CredentialSchema.parse(Bun.env);
    const context = Context.current();
    const checkpoint: unknown = context.info.heartbeatDetails;
    const s3 = new S3Client({
      endpoint: "https://s3.us-west-004.backblazeb2.com",
      region: "us-west-004",
      forcePathStyle: true,
      credentials: {
        accessKeyId: credentials.BACKBLAZE_INVENTORY_KEY_ID,
        secretAccessKey: credentials.BACKBLAZE_INVENTORY_KEY,
      },
    });

    try {
      const counts = await scanBackblazeVersions(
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
                abortSignal: AbortSignal.any([
                  context.cancellationSignal,
                  AbortSignal.timeout(45_000),
                ]),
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
        CheckpointSchema.optional().parse(checkpoint),
      );
      const current = { bucket, version: "current" };
      const historical = { bucket, version: "historical" };
      backblazeStorageBytes.set(current, counts.currentBytes);
      backblazeStorageBytes.set(historical, counts.historicalBytes);
      backblazeVersions.set(current, counts.currentVersions);
      backblazeVersions.set(historical, counts.historicalVersions);
      backblazeInventoryTimestamp.set({ bucket }, Date.now() / 1000);
    } finally {
      s3.destroy();
    }
  },
};
