import { Context } from "@temporalio/activity";
import { CloudflareClient } from "@shepherdjerred/ops-clients/cloudflare.ts";
import { EdgeClient } from "@shepherdjerred/ops-clients/web-insights/edge-client.ts";
import {
  R2_ANALYTICS_GROUP_LIMIT,
  R2_ANALYTICS_OPERATION_LIMIT,
} from "@shepherdjerred/ops-clients/web-insights/edge-queries.ts";
import type {
  EdgeFetch,
  R2Analytics,
} from "@shepherdjerred/ops-clients/web-insights/edge-types.ts";
import {
  cloudflareR2EstimatedMonthlyCostUsd,
  cloudflareR2LastSuccessTimestampSeconds,
  cloudflareR2Objects,
  cloudflareR2Operations30d,
  cloudflareR2StorageBytes,
} from "#observability/object-storage/r2.ts";

const DAY_MS = 86_400_000;
const PROVIDER = { provider: "cloudflare_r2" } as const;
const CLASS_A_ACTIONS = new Set([
  "ListBuckets",
  "PutBucket",
  "ListObjects",
  "PutObject",
  "CopyObject",
  "CompleteMultipartUpload",
  "CreateMultipartUpload",
  "LifecycleStorageTierTransition",
  "ListMultipartUploads",
  "UploadPart",
  "UploadPartCopy",
  "ListParts",
  "PutBucketEncryption",
  "PutBucketCors",
  "PutBucketLifecycleConfiguration",
]);
const CLASS_B_ACTIONS = new Set([
  "HeadBucket",
  "HeadObject",
  "GetObject",
  "UsageSummary",
  "GetBucketEncryption",
  "GetBucketLocation",
  "GetBucketCors",
  "GetBucketLifecycleConfiguration",
]);
const FREE_ACTIONS = new Set([
  "DeleteObject",
  "DeleteBucket",
  "AbortMultipartUpload",
]);

type OperationClass = "a" | "b" | "free" | "unclassified";
type Operations = Record<OperationClass, number>;

function operationClass(action: string): OperationClass {
  if (CLASS_A_ACTIONS.has(action)) return "a";
  if (CLASS_B_ACTIONS.has(action)) return "b";
  if (FREE_ACTIONS.has(action)) return "free";
  return "unclassified";
}

function reconcileR2Storage(
  storage: R2Analytics["storage"],
  buckets: readonly { name: string; storageClass: string }[],
): R2Analytics["storage"] {
  if (buckets.some((bucket) => bucket.storageClass !== "Standard")) {
    throw new Error("Cloudflare R2 cost estimation requires Standard buckets");
  }
  const observed = new Set(storage.map((row) => row.bucketName));
  const active = new Set(buckets.map((bucket) => bucket.name));
  if (buckets.some((bucket) => !observed.has(bucket.name))) {
    throw new Error(
      "Cloudflare R2 analytics is missing storage for active buckets",
    );
  }
  return storage.filter((row) => active.has(row.bucketName));
}

export function summarizeR2Usage(
  analytics: R2Analytics,
  buckets: readonly { name: string; storageClass: string }[],
  now: Date,
) {
  if (
    analytics.storage.length >= R2_ANALYTICS_GROUP_LIMIT ||
    analytics.operations.length >= R2_ANALYTICS_OPERATION_LIMIT
  ) {
    throw new Error("Cloudflare R2 analytics reached the result limit");
  }
  const storage = reconcileR2Storage(analytics.storage, buckets);
  const operationsByBucket = new Map<string, Operations>();
  for (const row of storage) {
    operationsByBucket.set(row.bucketName, {
      a: 0,
      b: 0,
      free: 0,
      unclassified: 0,
    });
  }
  for (const row of analytics.operations) {
    const operations = operationsByBucket.get(row.bucketName) ?? {
      a: 0,
      b: 0,
      free: 0,
      unclassified: 0,
    };
    operations[operationClass(row.actionType)] += row.requests;
    operationsByBucket.set(row.bucketName, operations);
  }

  const storageBytes = storage.reduce(
    (total, row) => total + row.payloadSize + row.metadataSize,
    0,
  );
  let classA = 0;
  let classB = 0;
  for (const operations of operationsByBucket.values()) {
    classA += operations.a;
    classB += operations.b;
  }

  // This account uses Standard pay-as-you-go storage and predates 2027.
  // Storage uses the current daily peak as a steady monthly run rate.
  // Provider operation statuses do not identify every nonbillable error,
  // so known Class A/B operations include all returned statuses.
  // https://developers.cloudflare.com/r2/pricing/
  const rate = now.getTime() < Date.UTC(2027, 2, 15) ? 0.015 : 0.0185;
  const monthlyCost =
    Math.max(0, Math.ceil(storageBytes / 1_000_000_000) - 10) * rate +
    Math.max(0, Math.ceil(classA / 1_000_000) - 1) * 4.5 +
    Math.max(0, Math.ceil(classB / 1_000_000) - 10) * 0.36;

  return { storage, operationsByBucket, monthlyCost };
}

export async function collectCloudflareR2Usage(): Promise<void> {
  const token = Bun.env["CLOUDFLARE_WEB_INSIGHTS_API_TOKEN"]?.trim();
  if (token === undefined || token.length === 0) {
    throw new Error(
      "CLOUDFLARE_WEB_INSIGHTS_API_TOKEN is required for R2 analytics",
    );
  }
  const { cancellationSignal } = Context.current();
  const request: EdgeFetch = (input, init) =>
    fetch(input, {
      ...init,
      signal: AbortSignal.any([
        cancellationSignal,
        AbortSignal.timeout(30_000),
      ]),
    });
  const client = new EdgeClient({ token, fetch: request });
  const zones = await client.listZones();
  const accounts = new Set(zones.map((zone) => zone.accountId).filter(Boolean));
  const [accountId] = accounts;
  if (accountId === undefined || accounts.size !== 1) {
    throw new Error("Expected exactly one Cloudflare account for R2 analytics");
  }

  const now = new Date();
  const inventory = new CloudflareClient({ apiToken: token, fetch: request });
  const [observed, buckets] = await Promise.all([
    client.getR2Analytics(accountId, {
      operationLimit: R2_ANALYTICS_OPERATION_LIMIT,
      sinceIso: new Date(now.getTime() - 30 * DAY_MS).toISOString(),
      storageSinceIso: new Date(now.getTime() - DAY_MS).toISOString(),
      untilIso: now.toISOString(),
    }),
    inventory.listR2BucketInventory(accountId),
  ]);
  cancellationSignal.throwIfAborted();
  const { storage, operationsByBucket, monthlyCost } = summarizeR2Usage(
    observed,
    buckets,
    now,
  );

  cloudflareR2StorageBytes.reset();
  cloudflareR2Objects.reset();
  cloudflareR2Operations30d.reset();
  for (const row of storage) {
    const labels = { bucket: row.bucketName };
    cloudflareR2StorageBytes.set(labels, row.payloadSize + row.metadataSize);
    cloudflareR2Objects.set(labels, row.objectCount);
  }
  for (const [bucket, operations] of operationsByBucket) {
    const scope = bucket.length > 0 ? "bucket" : "account";
    for (const [kind, count] of Object.entries(operations)) {
      cloudflareR2Operations30d.set({ bucket, class: kind, scope }, count);
    }
  }
  cloudflareR2EstimatedMonthlyCostUsd.set(PROVIDER, monthlyCost);
  cloudflareR2LastSuccessTimestampSeconds.set(PROVIDER, Date.now() / 1000);
}
