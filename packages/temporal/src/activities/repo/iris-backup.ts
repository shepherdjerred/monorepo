import { createHash } from "node:crypto";
import { Context } from "@temporalio/activity";
import { z } from "zod";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import {
  irisBackupConfig,
  type IrisBackupEnvironment,
} from "#config/iris-backup.ts";
import {
  irisBackupLastSuccessTimestampSeconds,
  irisBackupStoredBytes,
} from "#observability/metrics-ops-schedules.ts";
import {
  createS3GitBackupStore,
  type GitBackupObjectStore,
} from "./git-backup-store.ts";

const PREFIX = "iris/";
const KEY = /^iris\/\d{4}-\d{2}-\d{2}T\d{6}Z\.tar\.zst\.age$/u;
/** One a day, so about a month. */
export const BACKUPS_KEPT = 30;
/** Every age file starts with this. Anything else could be readable text. */
const AGE_HEADER = "age-encryption.org/v1\n";

const ReceiptHeadersSchema = z.object({
  sha256: z.string().regex(/^[a-f0-9]{64}$/u),
  files: z.coerce.number().int().positive(),
  skipped: z.coerce.number().int().nonnegative(),
});

export type IrisBackupReceipt = {
  readonly key: string;
  readonly bytes: number;
  readonly files: number;
  readonly skippedScratchFiles: number;
  readonly expired: readonly string[];
};

type Store = Pick<GitBackupObjectStore, "putBytes" | "listKeys" | "deleteKeys">;

export type IrisBackupDependencies = {
  readonly environment?: IrisBackupEnvironment;
  readonly store?: Store;
  readonly now?: () => Date;
};

function backupKey(at: Date): string {
  const stamp = at
    .toISOString()
    .replaceAll(":", "")
    .replace(/\.\d+Z$/u, "Z");
  return `${PREFIX}${stamp}.tar.zst.age`;
}

/** Every backup but the newest ones. Names sort by time. */
export function expiredBackups(keys: readonly string[]): string[] {
  return keys
    .filter((key) => KEY.test(key))
    .toSorted()
    .slice(0, -BACKUPS_KEPT);
}

/**
 * Fetch one encrypted archive from the Iris host, store it, then expire old
 * ones. This worker has no key, so it can keep backups but never read them.
 */
export async function storeIrisBackup(
  signal: AbortSignal,
  onProgress: (progress: { stage: string }) => void,
  dependencies: IrisBackupDependencies = {},
): Promise<IrisBackupReceipt> {
  const config = irisBackupConfig(dependencies.environment);
  const store =
    dependencies.store ?? createS3GitBackupStore(config.storeEnvironment);
  const startedAt = (dependencies.now ?? (() => new Date()))();

  onProgress({ stage: "fetch" });
  const response = await fetch(config.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${config.token}` },
    redirect: "error",
    signal,
  });
  if (!response.ok) {
    throw new Error(`The Iris host answered HTTP ${String(response.status)}`);
  }
  const headers = ReceiptHeadersSchema.parse({
    sha256: response.headers.get("X-Iris-Backup-Sha256"),
    files: response.headers.get("X-Iris-Backup-Files"),
    skipped: response.headers.get("X-Iris-Backup-Skipped"),
  });
  const body = new Uint8Array(await response.arrayBuffer());
  const digest = createHash("sha256").update(body).digest("hex");
  if (digest !== headers.sha256) {
    throw new Error("The Iris backup was damaged or cut short on the way");
  }
  const start = new TextDecoder().decode(body.subarray(0, AGE_HEADER.length));
  if (start !== AGE_HEADER) {
    throw new Error("The Iris backup is not encrypted, so it was not stored");
  }

  onProgress({ stage: "store" });
  const key = backupKey(startedAt);
  await store.putBytes(key, body, "application/octet-stream");

  onProgress({ stage: "expire" });
  const expired = expiredBackups(await store.listKeys(PREFIX));
  if (expired.length > 0) await store.deleteKeys(expired);

  irisBackupLastSuccessTimestampSeconds.set(startedAt.getTime() / 1000);
  irisBackupStoredBytes.set(body.byteLength);
  return {
    key,
    bytes: body.byteLength,
    files: headers.files,
    skippedScratchFiles: headers.skipped,
    expired,
  };
}

export const irisBackupActivities = {
  runIrisBackup: () =>
    withActivityHeartbeat(
      Context.current(),
      ({ signal, onProgress }) => storeIrisBackup(signal, onProgress),
      { stage: "start" },
    ),
};

export type IrisBackupActivities = typeof irisBackupActivities;
