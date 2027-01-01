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

const bySource = new Gauge({
  name: "backblaze_source_bytes",
  help: "Retained B2 bytes by fixed backup source, including historical versions",
  labelNames: ["bucket", "source", "version"] as const,
  registers: [register],
});

const recentUploads = new Gauge({
  name: "backblaze_source_new_bytes",
  help: "Still-retained B2 bytes uploaded in the 24 hours ending at scan start",
  labelNames: ["bucket", "source"] as const,
  registers: [register],
});

// Never use caller-controlled object names as metric labels or checkpoint keys.
const Source = z.enum([
  "sites",
  "sites-staging",
  "sites-legacy",
  "delivery",
  "git",
  "scout",
  "zfs",
  "catalog",
  "other",
]);

export function backupSource(key: string): z.infer<typeof Source> {
  if (key.startsWith("crypt/delivery-artifacts/sites/")) {
    return key.includes(".rclone_temp_multipart_") ? "sites-staging" : "sites";
  }
  if (key.startsWith("delivery-artifacts/sites/")) return "sites-legacy";
  if (key.startsWith("crypt/delivery-artifacts/")) return "delivery";
  if (key.startsWith("crypt/git-backups/")) return "git";
  if (/^crypt\/scout-(?:beta|prod)\//u.test(key)) return "scout";
  if (key.startsWith("zfspv-")) return "zfs";
  if (key.startsWith("torvalds/")) return "catalog";
  return "other";
}

const bytes = z.number().int().nonnegative();
const BreakdownSchema = z.object({
  asOf: bytes,
  sources: z.partialRecord(
    Source,
    z.object({
      current: bytes,
      historical: bytes,
      uploaded: bytes,
    }),
  ),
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
  Key: z.string().min(1),
  LastModified: z.date(),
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
  breakdown: BreakdownSchema.optional(),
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

function countVersions(
  page: ListObjectVersionsCommandOutput,
  tally: Checkpoint["counts"],
  breakdown: z.infer<typeof BreakdownSchema>,
  cursor?: Cursor,
) {
  // B2 can repeat IsLatest when pagination splits one key's history.
  // A continuation of an already listed key cannot be its current version.
  const seen = new Set(
    page.DeleteMarkers?.filter((marker) => marker.IsLatest === true).map(
      (marker) => marker.Key,
    ),
  );
  if (cursor) seen.add(cursor.key);
  for (const entry of page.Versions ?? []) {
    const version = VersionSchema.parse(entry);
    const current = version.IsLatest && !seen.has(version.Key);
    seen.add(version.Key);
    const source = backupSource(version.Key);
    const row = (breakdown.sources[source] ??= {
      current: 0,
      historical: 0,
      uploaded: 0,
    });
    row[current ? "current" : "historical"] += version.Size;
    const age = breakdown.asOf - version.LastModified.getTime();
    if (age >= 0 && age < 86_400_000) row.uploaded += version.Size;
    if (current) {
      tally.currentBytes += version.Size;
      tally.currentVersions++;
    } else {
      tally.historicalBytes += version.Size;
      tally.historicalVersions++;
    }
  }
}

export async function scanBackblazeVersions(
  nextPage: (cursor?: Cursor) => Promise<ListObjectVersionsCommandOutput>,
  save: (checkpoint: Checkpoint) => void,
  shouldYield: () => boolean,
  previous?: Checkpoint,
): Promise<Checkpoint> {
  // A pre-upgrade cursor is missing attribution for its initial pages.
  // Restart from page one instead of reporting a misleading partial breakdown.
  const resume = previous?.breakdown === undefined ? undefined : previous;
  const breakdown: z.infer<typeof BreakdownSchema> = structuredClone(
    resume?.breakdown ?? { asOf: Date.now(), sources: {} },
  );
  const tally = {
    currentBytes: 0,
    historicalBytes: 0,
    currentVersions: 0,
    historicalVersions: 0,
    ...resume?.counts,
  };
  let cursor = resume?.cursor;
  for (let pageNumber = 1; ; pageNumber++) {
    const page = await nextPage(cursor);
    countVersions(page, tally, breakdown, cursor);
    if (page.IsTruncated !== true) {
      return { counts: tally, breakdown };
    }
    const next = CursorSchema.parse({
      key: page.NextKeyMarker,
      version: page.NextVersionIdMarker,
    });
    if (next.key === cursor?.key && next.version === cursor.version) {
      throw new Error("Backblaze version listing did not advance");
    }
    cursor = next;
    const checkpoint = {
      counts: { ...tally },
      cursor,
      breakdown: structuredClone(breakdown),
    };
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
      if (result.breakdown === undefined)
        throw new Error("Missing complete B2 breakdown");
      // Set zeros too, so the previous scan cannot survive a completed purge.
      for (const source of Source.options) {
        const row = result.breakdown.sources[source];
        bySource.set({ bucket, source, version: "current" }, row?.current ?? 0);
        bySource.set(
          { bucket, source, version: "historical" },
          row?.historical ?? 0,
        );
        recentUploads.set({ bucket, source }, row?.uploaded ?? 0);
      }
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
