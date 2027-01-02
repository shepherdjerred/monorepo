import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import { z } from "zod";
import {
  ambiguousKeys,
  isStream,
  reviewSite,
  reviewZfs,
  type Roots,
  Version,
} from "./backup-review.ts";

const endpoint = "https://s3.us-west-004.backblazeb2.com";
const bucket = "sjerred-velero";
const SiteEvidence = z.object({
  summary: z.object({
    timestamp: z.iso.datetime(),
    sites: z.number().positive(),
  }),
  covered: z
    .array(
      z.object({
        key: z.string(),
        sources: z
          .array(
            z.object({ sourceRevision: z.string().regex(/^[0-9a-f]{40}$/u) }),
          )
          .min(1),
      }),
    )
    .min(1),
});

async function command(cmd: string[]) {
  const proc = Bun.spawn(cmd, {
    windowsHide: true,
    stdout: "pipe",
    stderr: "inherit",
  });
  const output = await new Response(proc.stdout).text();
  if ((await proc.exited) !== 0)
    throw new Error("Inventory command failed " + cmd.slice(0, 3).join(" "));
  return output;
}

async function list(profile: string, target: string, prefix: string) {
  const json: unknown = JSON.parse(
    await command([
      "aws",
      "--profile",
      profile,
      "s3api",
      "list-object-versions",
      "--no-cli-pager",
      "--bucket",
      target,
      "--prefix",
      prefix,
      "--output",
      "json",
    ]),
  );
  const data = z
    .object({
      Versions: z.array(Version).default([]),
      DeleteMarkers: z
        .array(Version.omit({ Size: true, ETag: true }))
        .default([]),
      NextToken: z.never().optional(),
      IsTruncated: z.literal(false).optional(),
    })
    .parse(json);
  const versions = [...data.Versions, ...data.DeleteMarkers];
  const unique = new Set(versions.map((row) => row.Key + "\0" + row.VersionId));
  if (
    unique.size !== versions.length ||
    versions.some((row) => !row.Key.startsWith(prefix))
  ) {
    throw new Error("Duplicate version or unexpected prefix");
  }
  const ambiguous = ambiguousKeys(versions);
  if (target === bucket && (ambiguous.size > 0 || data.Versions.length === 0)) {
    throw new Error("Missing or ambiguous Velero inventory");
  }
  return { files: data.Versions, markers: data.DeleteMarkers, ambiguous };
}

export async function resources<T extends z.ZodType>(name: string, schema: T) {
  const json: unknown = JSON.parse(
    await command([
      "kubectl",
      "--context",
      "admin@torvalds",
      "get",
      name,
      "-A",
      "-o",
      "json",
    ]),
  );
  return z.object({ items: z.array(schema) }).parse(json).items;
}

const named = z.object({ name: z.string().min(1) });
const operation = z.object({
  metadata: named,
  status: z.object({ phase: z.string() }),
});
async function liveRoots(): Promise<Roots> {
  const locations = await resources(
    "backupstoragelocations.velero.io",
    z.object({
      spec: z.object({
        objectStorage: z.object({
          bucket: z.literal(bucket),
          prefix: z.string(),
        }),
        config: z.object({ s3Url: z.literal(endpoint) }),
      }),
      status: z.object({ phase: z.literal("Available") }),
    }),
  );
  const prefixes = locations.map((row) => row.spec.objectStorage.prefix).sort();
  if (prefixes.join(",") !== "torvalds/age/backups/,torvalds/backups/")
    throw new Error("Unknown catalog layout");
  const backups = await resources("backups.velero.io", operation);
  const restores = await resources("restores.velero.io", operation);
  const snapshots = await resources(
    "zfsbackups.zfs.openebs.io",
    z.object({
      spec: z.object({
        volumeName: z.string(),
        snapName: z.string(),
        prevSnapName: z.string().optional(),
      }),
    }),
  );
  const volumes = await resources(
    "pv",
    z.object({
      metadata: named,
      spec: z.object({
        claimRef: named.extend({ namespace: z.string() }).optional(),
      }),
    }),
  );
  if (backups.length === 0 || snapshots.length === 0 || volumes.length === 0)
    throw new Error("Incomplete recovery roots");
  return {
    backups: new Set(backups.map((b) => b.metadata.name)),
    snapshots: new Set(
      snapshots.flatMap(({ spec }) =>
        [spec.snapName, spec.prevSnapName]
          .filter((name) => name !== undefined)
          .map((name) => spec.volumeName + "/" + name),
      ),
    ),
    volumes: new Map(
      volumes.flatMap(({ metadata, spec }) =>
        spec.claimRef
          ? [
              [
                metadata.name,
                spec.claimRef.namespace + "/" + spec.claimRef.name,
              ] as const,
            ]
          : [],
      ),
    ),
    busy: [...backups, ...restores].some(
      (row) =>
        ![
          "Completed",
          "Failed",
          "PartiallyFailed",
          "FailedValidation",
        ].includes(row.status.phase),
    ),
  };
}

async function readChains(files: Version[]) {
  const s3 = new Bun.S3Client({
    bucket,
    endpoint,
    region: "us-west-004",
    accessKeyId: z.string().min(1).parse(Bun.env["B2_VELERO_ACCESS_KEY_ID"]),
    secretAccessKey: z
      .string()
      .min(1)
      .parse(Bun.env["B2_VELERO_SECRET_ACCESS_KEY"]),
  });
  const result = new Map<string, unknown>();
  const current = new Set(
    files.filter((row) => row.IsLatest).map((row) => row.Key),
  );
  const queue = [...current].filter(
    (key) => isStream(key) && current.has(key + ".chain.json"),
  );
  async function read() {
    for (let key = queue.pop(); key !== undefined; key = queue.pop()) {
      const metadata: unknown = await s3.file(key + ".chain.json").json();
      result.set(key, metadata);
    }
  }
  await Promise.all(Array.from({ length: 6 }, read));
  return result;
}

function digest(data: string) {
  return createHash("sha256").update(data).digest("hex");
}

async function inventory(sites: string) {
  const evidence = await Bun.file(sites).text();
  const proof = SiteEvidence.parse(JSON.parse(evidence));
  const sources = new Map(
    proof.covered.map((row) => [
      row.key,
      row.sources.map((s) => s.sourceRevision).sort(),
    ]),
  );
  const since = new Date().toISOString();
  const before = await liveRoots();
  const velero = await list("b2-velero", bucket, "");
  const [chains, encrypted, legacy] = await Promise.all([
    readChains(velero.files),
    list(
      "b2-seaweedfs-backups",
      "seaweedfs-backups",
      "crypt/delivery-artifacts/sites/",
    ),
    list(
      "b2-seaweedfs-backups",
      "seaweedfs-backups",
      "delivery-artifacts/sites/",
    ),
  ]);
  const roots = await liveRoots();
  roots.busy ||= before.busy;
  for (const item of before.backups) roots.backups.add(item);
  for (const item of before.snapshots) roots.snapshots.add(item);
  for (const [volume, claim] of roots.volumes) {
    if (before.volumes.get(volume) !== claim) roots.volumes.delete(volume);
  }
  const ambiguous = new Set([...encrypted.ambiguous, ...legacy.ambiguous]);
  const records = [
    ...reviewZfs(velero.files, chains, roots),
    ...[...encrypted.files, ...legacy.files].map((row) =>
      reviewSite(row, sources, ambiguous),
    ),
  ];
  const markers = [
    ...velero.markers.map((row) => ({ ...row, bucket })),
    ...[...encrypted.markers, ...legacy.markers].map((row) => ({
      ...row,
      bucket: "seaweedfs-backups",
    })),
  ];
  const totals = new Map<string, { count: number; bytes: number }>();
  for (const row of records) {
    const key = row.bucket + "/" + row.reason;
    const entry = totals.get(key) ?? { count: 0, bytes: 0 };
    entry.count++;
    entry.bytes += row.Size;
    totals.set(key, entry);
  }
  const review = records.filter((row) => row.reason.startsWith("review-"));
  const proposed = new Set(review.map((row) => row.Key));
  // Bind every version and marker of proposed names. Removing a current
  // version can otherwise expose a previous one.
  const history = [...records, ...markers].filter((row) =>
    proposed.has(row.Key),
  );
  return {
    format: 1,
    since,
    through: new Date().toISOString(),
    mode: "review-only",
    siteEvidenceSha256: digest(evidence),
    siteEvidenceAt: proof.summary.timestamp,
    required: [
      "Verify the live site filter, source and rollback evidence again",
      "Validate Velero TTL deletion receipts, encrypted headers and restore evidence under lock",
      "Obtain approval of exact versions, re-list all dependencies and reject any drift",
      "Retain all markers and pending lifecycle versions",
    ],
    busy: roots.busy,
    totals: Object.fromEntries(totals),
    reviewSha256: digest(JSON.stringify(history)),
    records,
    markers,
  };
}

if (import.meta.main) {
  const [sites, output, reviewedHash] = z
    .union([
      z.tuple([z.string(), z.string()]),
      z.tuple([z.string(), z.string(), z.string().regex(/^[a-f0-9]{64}$/u)]),
    ])
    .parse(Bun.argv.slice(2));
  const report = await inventory(sites);
  await writeFile(output, JSON.stringify(report) + "\n", {
    flag: "wx",
    mode: 0o600,
  });
  if (
    reviewedHash !== undefined &&
    (report.busy || reviewedHash !== report.reviewSha256)
  ) {
    throw new Error(
      "Recovery state or proposed versions changed. Review the fresh inventory.",
    );
  }
  console.log(
    JSON.stringify({
      totals: report.totals,
      reviewSha256: report.reviewSha256,
    }),
  );
}
