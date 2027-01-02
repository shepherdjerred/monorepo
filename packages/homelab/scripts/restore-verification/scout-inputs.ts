import { lstat, readdir } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";

export class InvalidEvidence extends Error {}

export function check(value: boolean, reason: string): void {
  if (!value) throw new InvalidEvidence(reason);
}

export const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const name = z.string().regex(/^[a-z0-9][a-z0-9.-]+$/u);
const identity = z.object({ name, uid: z.string().min(1) });
const timestamp = z.iso.datetime({ offset: true });
export const erasures = z.object({
  namespace: name,
  capturedAt: timestamp,
  hashes: z.array(digest),
});
const claim = z.object({
  metadata: identity.extend({
    namespace: name,
    labels: z.record(z.string(), z.string()).default({}),
  }),
  status: z.object({ phase: z.literal("Bound") }),
});
const backup = z.object({
  metadata: identity,
  status: z.object({
    phase: z.literal("Completed"),
    startTimestamp: timestamp,
    completionTimestamp: timestamp,
  }),
});
const restore = z.object({
  metadata: identity,
  spec: z.object({
    backupName: name,
    namespaceMapping: z.record(z.string(), name),
  }),
  status: z.object({
    phase: z.literal("Completed"),
    completionTimestamp: timestamp,
  }),
});

const copy = z.object({
  key: z
    .string()
    .regex(/^(?:games|prematch|leaderboards|crawl\/v1)\//u)
    .refine(
      (key) =>
        !key.includes("\\") &&
        key.split("/").every((part) => !["", ".", ".."].includes(part)),
    ),
  versionId: z
    .string()
    .min(1)
    .refine((id) => !["null", "latest"].includes(id.toLowerCase())),
});
const manifest = z.object({
  namespace: name,
  backupName: name,
  asOf: timestamp,
  postgresSha256: digest,
  referenceSha256: digest,
  objects: z.array(copy.extend({ sha256: digest })).min(1),
});
const database = z.object({
  database: z.literal("scout"),
  accounts: z.number().int().positive(),
  segments: z
    .array(z.object({ day: z.iso.date(), key: z.string(), sha256: digest }))
    .min(1),
  erased: z.array(digest),
});

export async function hashFile(file: string): Promise<string> {
  const hash = new Bun.CryptoHasher("sha256");
  for await (const bytes of Bun.file(file).stream()) hash.update(bytes);
  return hash.digest("hex");
}

export async function readJson<T>(
  dir: string,
  file: string,
  schema: z.ZodType<T>,
): Promise<T> {
  return schema.parse(await Bun.file(path.join(dir, file)).json());
}

export async function verifyBindings(
  directory: string,
  stage: "beta" | "prod",
) {
  const namespace = `scout-${stage}`;
  const point = await readJson(directory, "b2.json", manifest);
  const source = await readJson(directory, "backup.json", backup);
  const recovery = await readJson(directory, "restore.json", restore);
  const pg = await readJson(directory, "postgres-pvc.json", claim);
  const lake = await readJson(directory, "claim.json", claim);
  const isolated = recovery.spec.namespaceMapping[namespace];
  check(
    point.namespace === namespace &&
      point.backupName === source.metadata.name &&
      recovery.spec.backupName === point.backupName &&
      Date.parse(source.status.startTimestamp) <= Date.parse(point.asOf) &&
      Date.parse(point.asOf) <= Date.parse(source.status.completionTimestamp) &&
      Date.parse(source.status.completionTimestamp) <=
        Date.parse(recovery.status.completionTimestamp),
    "B2 recovery point and completed Velero backup do not match",
  );
  check(
    isolated !== undefined &&
      !["scout-prod", "scout-beta"].includes(isolated) &&
      pg.metadata.namespace === isolated &&
      lake.metadata.namespace === isolated &&
      pg.metadata.name === `pgdata-${namespace}-postgresql-0` &&
      pg.metadata.labels["velero.io/restore-name"] === recovery.metadata.name &&
      pg.metadata.labels["velero.io/backup-name"] === point.backupName &&
      lake.metadata.name === "scout-storage-claim" &&
      lake.metadata.labels["velero.io/restore-name"] === undefined &&
      lake.metadata.uid !== pg.metadata.uid,
    "Expected an isolated PostgreSQL restore and a fresh lake claim",
  );
  const mounted = await lstat(path.join(directory, "claim"));
  check(mounted.isDirectory(), "Claim must be a mounted directory");
  const b2ManifestSha256 = await hashFile(path.join(directory, "b2.json"));
  const binding = new Bun.CryptoHasher("sha256")
    .update(
      JSON.stringify([
        b2ManifestSha256,
        source.metadata.uid,
        recovery.metadata.uid,
        pg.metadata.uid,
        lake.metadata.uid,
        mounted.dev,
        mounted.ino,
      ]),
    )
    .digest("hex");
  return {
    namespace,
    point,
    b2ManifestSha256,
    binding,
    restoredAt: recovery.status.completionTimestamp,
  };
}

export async function filesIn(directory: string): Promise<string[]> {
  const root = await lstat(directory);
  check(root.isDirectory(), "Expected a regular directory");
  const entries = await readdir(directory, {
    recursive: true,
    withFileTypes: true,
  });
  const files: string[] = [];
  for (const entry of entries) {
    check(
      entry.isDirectory() || entry.isFile(),
      "Unexpected link or special file in recovery input",
    );
    if (entry.isFile())
      files.push(
        path.relative(directory, path.join(entry.parentPath, entry.name)),
      );
  }
  return files;
}

async function verifyDownloads(
  directory: string,
  point: z.infer<typeof manifest>,
) {
  const root = path.join(directory, "objects");
  const items = await readJson(directory, "downloads.json", z.array(copy));
  const copies = new Map(items.map((item) => [item.key, item.versionId]));
  const expected = new Map(
    point.objects.map((item) => [item.key, item.sha256]),
  );
  const files = await filesIn(root);
  check(
    files.length === expected.size &&
      expected.size === point.objects.length &&
      copies.size === expected.size &&
      copies.size === items.length &&
      point.objects.every((item) => copies.get(item.key) === item.versionId),
    "Missing, duplicate or mismatched B2 version",
  );
  for (const prefix of ["games/", "prematch/", "leaderboards/", "crawl/v1/"]) {
    check(
      files.some((key) => key.startsWith(prefix)),
      "Missing Scout source prefix",
    );
  }
  for (let offset = 0; offset < files.length; offset += 16) {
    await Promise.all(
      files.slice(offset, offset + 16).map(async (key) => {
        check(
          expected.get(key) === (await hashFile(path.join(root, key))),
          "Decrypted B2 content mismatch",
        );
      }),
    );
  }
  return expected;
}

export async function verifyInputs(
  directory: string,
  point: z.infer<typeof manifest>,
  startedAt: string,
) {
  const expected = await verifyDownloads(directory, point);
  check(
    (await hashFile(path.join(directory, "postgres.json"))) ===
      point.postgresSha256 &&
      (await hashFile(path.join(directory, "reference.json"))) ===
        point.referenceSha256,
    "PostgreSQL export or report reference changed",
  );
  const pg = await readJson(directory, "postgres.json", database);
  const current = await readJson(directory, "erased.json", erasures);
  const erased = new Set(pg.erased);
  check(
    current.namespace === point.namespace &&
      Date.parse(current.capturedAt) >= Date.parse(startedAt) &&
      Date.parse(current.capturedAt) <= Date.now() &&
      current.hashes.every((id) => erased.has(id)),
    "Restored database lacks a current erasure",
  );
  const cutoff = new Date(Date.parse(startedAt) - 41 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const ledger = new Map<string, string>();
  for (const row of pg.segments) {
    if (row.day < cutoff) continue;
    check(
      row.day <= startedAt.slice(0, 10) &&
        !ledger.has(row.sha256) &&
        row.key.startsWith("crawl/v1/") &&
        row.key.endsWith(`/dt=${row.day}/seg-${row.sha256}.ndjson.zst`) &&
        expected.get(row.key) === row.sha256,
      "Missing or mismatched PostgreSQL crawl segment",
    );
    ledger.set(row.sha256, row.day);
  }
  check(ledger.size > 0, "No committed segments in the 42-day window");
  return {
    ledger,
    accounts: pg.accounts,
    erased: pg.erased,
    objects: expected.size,
  };
}
