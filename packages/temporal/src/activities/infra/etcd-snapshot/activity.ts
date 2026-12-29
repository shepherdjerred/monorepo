import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";
import { Context } from "@temporalio/activity";
import { z } from "zod";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import {
  etcdSnapshotLastSuccessTimestampSeconds,
  etcdSnapshotStoredBytes,
} from "#observability/metrics-ops-schedules.ts";
import {
  takeSnapshot,
  verifySnapshotDigest,
  type SnapshotFacts,
} from "./capture.ts";
import { encryptSnapshot } from "./encrypt.ts";
import { expiredSnapshots, snapshotKey } from "./retention.ts";
import { createSnapshotStore, type SnapshotStore } from "./store.ts";

const EnvironmentSchema = z.object({
  /**
   * Hybrid X25519 and ML-KEM-768 only: Backblaze's classical TLS lets a
   * recorded upload be decrypted later, so the archive must resist that itself.
   */
  ETCD_SNAPSHOT_AGE_RECIPIENT: z.string().startsWith("age1pq1"),
  /** Memory-backed, so the plaintext database never reaches a disk. */
  ETCD_SNAPSHOT_WORK_DIR: z.string().startsWith("/"),
});

export type EtcdSnapshotReceipt = SnapshotFacts & {
  readonly key: string;
  readonly capturedAt: string;
  readonly storedBytes: number;
};

export type EtcdSnapshotDependencies = {
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly store?: SnapshotStore;
  readonly take?: typeof takeSnapshot;
  readonly now?: () => Date;
};

type Hooks = {
  readonly signal: AbortSignal;
  readonly onProgress: (progress: { stage: string }) => void;
};

/** Take, verify, encrypt and upload one snapshot, in that order. */
export async function captureSnapshot(
  { signal, onProgress }: Hooks,
  dependencies: EtcdSnapshotDependencies = {},
): Promise<EtcdSnapshotReceipt> {
  const now = dependencies.now ?? (() => new Date());
  const take = dependencies.take ?? takeSnapshot;
  const store = dependencies.store ?? createSnapshotStore();
  const environment = EnvironmentSchema.parse(
    dependencies.environment ?? Bun.env,
  );

  const directory = await mkdtemp(
    path.join(environment.ETCD_SNAPSHOT_WORK_DIR, "snapshot-"),
  );
  try {
    const file = path.join(directory, "etcd.db");
    const capturedAt = now();
    onProgress({ stage: "snapshot" });
    const { revision, keys } = await take(file, signal);

    onProgress({ stage: "verify" });
    const bytes = await verifySnapshotDigest(file);

    onProgress({ stage: "encrypt" });
    const encrypted = await encryptSnapshot(
      file,
      environment.ETCD_SNAPSHOT_AGE_RECIPIENT,
      signal,
    );

    onProgress({ stage: "upload" });
    const key = snapshotKey(capturedAt, revision);
    await store.put(key, encrypted, signal);

    etcdSnapshotLastSuccessTimestampSeconds.set(capturedAt.getTime() / 1000);
    etcdSnapshotStoredBytes.set(encrypted.byteLength);
    return {
      key,
      capturedAt: capturedAt.toISOString(),
      bytes,
      revision,
      keys,
      storedBytes: encrypted.byteLength,
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Delete this activity's own snapshots that are past retention. */
export async function pruneSnapshots(
  signal: AbortSignal,
  store: SnapshotStore = createSnapshotStore(),
  now: Date = new Date(),
): Promise<string[]> {
  const expired = expiredSnapshots(await store.list(signal), now);
  for (const key of expired) {
    await store.remove(key, signal);
  }
  return expired;
}

export const etcdSnapshotActivities = {
  captureEtcdSnapshot: () =>
    withActivityHeartbeat(
      Context.current(),
      (hooks) => captureSnapshot(hooks),
      { stage: "start" },
    ),
  pruneEtcdSnapshots: () =>
    withActivityHeartbeat(
      Context.current(),
      ({ signal }) => pruneSnapshots(signal),
      { stage: "prune-etcd-snapshots" },
    ),
};

export type EtcdSnapshotActivities = typeof etcdSnapshotActivities;
