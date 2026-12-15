import { Context } from "@temporalio/activity";
import * as k8s from "@kubernetes/client-node";
import { z } from "zod";
import {
  veleroLiveBackupCount,
  veleroManagedSnapshotCount,
  veleroOrphanAuditDurationSeconds,
  veleroOrphanAuditRunsTotal,
  veleroOrphanBackupCrOldestAgeSeconds,
  veleroOrphanBackupCrsTotal,
  veleroOrphanLocalBytes,
  veleroOrphanLocalBytesTotal,
  veleroOrphanLocalSnapshots,
  veleroOrphanLocalSnapshotsTotal,
  zfsDatasetSnapshotCount,
} from "#observability/metrics.ts";
import {
  selectRunningReadyNodePods,
  type KubernetesNodePod,
  type KubernetesNodePodCandidate,
} from "#shared/infra/kubernetes-node-pods.ts";
import { kubectlExecInPod } from "#shared/infra/kubectl-exec.ts";

// The audit detects ZFS snapshots on PVC datasets whose name does not match
// any live `velero.io/v1/Backup` CR. Such snapshots are orphans from a prior
// Velero deployment whose deletion path failed to run during teardown.

const NAMESPACE_OPENEBS = "openebs";
const ZFS_NODE_LABEL = "role=openebs-zfs,app=openebs-zfs-node";
const ZFS_NODE_CONTAINER = "openebs-zfs-plugin";
const VELERO_API_GROUP = "velero.io";
const VELERO_API_VERSION = "v1";
const VELERO_NAMESPACE = "velero";
const ZFS_API_GROUP = "zfs.openebs.io";
const ZFS_API_VERSION = "v1";
const ZFS_BACKUP_PLURAL = "zfsbackups";
const ZFS_SNAPSHOT_PLURAL = "zfssnapshots";
// A ZFSBackup CR counts as orphan only when its parent Velero Backup is gone
// AND the CR is older than this fence. The 24h fence protects in-flight
// backups whose Backup CR may lag the per-volume ZFSBackup objects.
const ORPHAN_BACKUP_CR_FENCE_MS = 24 * 60 * 60 * 1000;

export type VeleroOrphanDataset = {
  node: string;
  pool: string;
  dataset: string;
  orphanCount: number;
  orphanBytes: number;
  liveCount: number;
  managedCount: number;
};

type ZfsNodePod = KubernetesNodePod;

export type ZfsBackupCrSummary = {
  name: string;
  creationTimestamp: string | undefined;
};

export type VeleroOrphanBackupCr = {
  name: string;
  ageSeconds: number;
};

export type VeleroOrphanBackupCrSelection = {
  orphan: VeleroOrphanBackupCr[];
  blocked: string[];
  liveAttached: number;
};

export type VeleroOrphanAuditResult = {
  liveBackupCount: number;
  totalSnapshotCount: number;
  totalOrphanCount: number;
  totalOrphanBytes: number;
  datasets: VeleroOrphanDataset[];
  orphanBackupCrCount: number;
  orphanBackupCrOldestAgeSeconds: number;
  blockedBackupCrCount: number;
  workflowDurationSeconds: number;
};

export type VeleroOrphanAuditActivities = typeof veleroOrphanAuditActivities;

export const veleroOrphanAuditActivities = {
  async runVeleroOrphanAudit(): Promise<VeleroOrphanAuditResult> {
    const startedAt = Date.now();
    let outcome: "success" | "failure" = "failure";
    try {
      Context.current().heartbeat({ phase: "list-velero-backups" });
      const liveBackups = await listLiveVeleroBackups();

      Context.current().heartbeat({ phase: "list-zfssnapshots" });
      const liveZfsSnapshots = await listLiveZfsSnapshots();

      Context.current().heartbeat({ phase: "find-zfs-node-pods" });
      const nodePods = await findZfsNodePods();

      Context.current().heartbeat({ phase: "list-zfs-orphans" });
      const datasets = await listZfsOrphanSnapshots(
        nodePods,
        liveBackups,
        liveZfsSnapshots,
      );

      Context.current().heartbeat({ phase: "list-zfsbackup-crs" });
      const backupCrs = await listZfsBackupCrs();
      const crSelection = selectOrphanZfsBackupCrs(
        backupCrs,
        liveBackups,
        Date.now(),
      );
      const orphanCrOldestAgeSeconds =
        crSelection.orphan.length === 0
          ? 0
          : Math.max(...crSelection.orphan.map((entry) => entry.ageSeconds));

      const totalOrphanCount = datasets.reduce(
        (sum, d) => sum + d.orphanCount,
        0,
      );
      const totalOrphanBytes = datasets.reduce(
        (sum, d) => sum + d.orphanBytes,
        0,
      );
      const totalSnapshotCount = datasets.reduce(
        (sum, d) => sum + d.orphanCount + d.liveCount,
        0,
      );

      // Reset per-dataset gauges before re-populating; otherwise stale labels
      // from removed datasets persist forever.
      veleroOrphanLocalSnapshots.reset();
      veleroOrphanLocalBytes.reset();
      zfsDatasetSnapshotCount.reset();
      veleroManagedSnapshotCount.reset();
      for (const d of datasets) {
        const labels = { node: d.node, pool: d.pool, dataset: d.dataset };
        veleroOrphanLocalSnapshots.set(labels, d.orphanCount);
        veleroOrphanLocalBytes.set(labels, d.orphanBytes);
        zfsDatasetSnapshotCount.set(labels, d.orphanCount + d.liveCount);
        veleroManagedSnapshotCount.set(labels, d.managedCount);
      }
      veleroOrphanLocalSnapshotsTotal.set(totalOrphanCount);
      veleroOrphanLocalBytesTotal.set(totalOrphanBytes);
      veleroLiveBackupCount.set(liveBackups.length);
      veleroOrphanBackupCrsTotal.set(crSelection.orphan.length);
      veleroOrphanBackupCrOldestAgeSeconds.set(orphanCrOldestAgeSeconds);

      outcome = "success";
      return {
        liveBackupCount: liveBackups.length,
        totalSnapshotCount,
        totalOrphanCount,
        totalOrphanBytes,
        datasets,
        orphanBackupCrCount: crSelection.orphan.length,
        orphanBackupCrOldestAgeSeconds: orphanCrOldestAgeSeconds,
        blockedBackupCrCount: crSelection.blocked.length,
        workflowDurationSeconds: (Date.now() - startedAt) / 1000,
      };
    } finally {
      veleroOrphanAuditRunsTotal.inc({ outcome });
      veleroOrphanAuditDurationSeconds.observe((Date.now() - startedAt) / 1000);
    }
  },
};

function loadCustomObjectsApi(): k8s.CustomObjectsApi {
  const kc = new k8s.KubeConfig();
  kc.loadFromCluster();
  return kc.makeApiClient(k8s.CustomObjectsApi);
}

function loadCoreApi(): k8s.CoreV1Api {
  const kc = new k8s.KubeConfig();
  kc.loadFromCluster();
  return kc.makeApiClient(k8s.CoreV1Api);
}

const BackupListSchema = z.object({
  items: z
    .array(
      z.object({
        metadata: z
          .object({
            name: z.string().min(1).optional(),
          })
          .optional(),
      }),
    )
    .optional(),
});

function parseCustomObjectNames(response: unknown): string[] {
  const parsed = BackupListSchema.parse(response);
  const names: string[] = [];
  for (const item of parsed.items ?? []) {
    const name = item.metadata?.name;
    if (typeof name === "string" && name.length > 0) {
      names.push(name);
    }
  }
  return names.toSorted();
}

async function listLiveVeleroBackups(): Promise<string[]> {
  const response: unknown =
    await loadCustomObjectsApi().listNamespacedCustomObject({
      group: VELERO_API_GROUP,
      version: VELERO_API_VERSION,
      namespace: VELERO_NAMESPACE,
      plural: "backups",
    });
  return parseCustomObjectNames(response);
}

async function listLiveZfsSnapshots(): Promise<ReadonlySet<string>> {
  const response: unknown =
    await loadCustomObjectsApi().listNamespacedCustomObject({
      group: ZFS_API_GROUP,
      version: ZFS_API_VERSION,
      namespace: NAMESPACE_OPENEBS,
      plural: ZFS_SNAPSHOT_PLURAL,
    });
  return new Set(parseCustomObjectNames(response));
}

const ZfsBackupListSchema = z.object({
  items: z
    .array(
      z.object({
        metadata: z
          .object({
            name: z.string().min(1).optional(),
            creationTimestamp: z.string().min(1).optional(),
          })
          .optional(),
      }),
    )
    .optional(),
});

async function listZfsBackupCrs(): Promise<ZfsBackupCrSummary[]> {
  const api = loadCustomObjectsApi();
  const response: unknown = await api.listNamespacedCustomObject({
    group: ZFS_API_GROUP,
    version: ZFS_API_VERSION,
    namespace: NAMESPACE_OPENEBS,
    plural: ZFS_BACKUP_PLURAL,
  });
  const parsed = ZfsBackupListSchema.parse(response);
  const summaries: ZfsBackupCrSummary[] = [];
  for (const item of parsed.items ?? []) {
    const name = item.metadata?.name;
    if (typeof name === "string" && name.length > 0) {
      summaries.push({
        name,
        creationTimestamp: item.metadata?.creationTimestamp,
      });
    }
  }
  return summaries.toSorted((left, right) =>
    left.name.localeCompare(right.name),
  );
}

// The velero-plugin names each per-volume record `<pv-name>.<backup-name>`
// (see `GenerateResourceName`), and neither side contains a dot. A CR is
// orphan when its suffix matches no live Velero Backup AND the CR is older
// than the 24h fence. Unparseable names and CRs without a timestamp fail
// closed into `blocked`: they are counted for visibility but never reported
// as orphans.
export function selectOrphanZfsBackupCrs(
  summaries: readonly ZfsBackupCrSummary[],
  liveBackups: readonly string[],
  nowMs: number,
): VeleroOrphanBackupCrSelection {
  const liveSet = new Set(liveBackups);
  const orphan: VeleroOrphanBackupCr[] = [];
  const blocked: string[] = [];
  let liveAttached = 0;
  for (const summary of summaries) {
    const parts = summary.name.split(".");
    if (
      parts.length !== 2 ||
      parts[0] === undefined ||
      parts[0].length === 0 ||
      parts[1] === undefined ||
      parts[1].length === 0
    ) {
      blocked.push(summary.name);
      continue;
    }
    if (liveSet.has(parts[1])) {
      liveAttached += 1;
      continue;
    }
    if (summary.creationTimestamp === undefined) {
      blocked.push(summary.name);
      continue;
    }
    const ageMs = nowMs - Date.parse(summary.creationTimestamp);
    if (!Number.isFinite(ageMs) || ageMs <= ORPHAN_BACKUP_CR_FENCE_MS) {
      blocked.push(summary.name);
      continue;
    }
    orphan.push({ name: summary.name, ageSeconds: Math.floor(ageMs / 1000) });
  }
  return {
    orphan: orphan.toSorted((left, right) =>
      left.name.localeCompare(right.name),
    ),
    blocked: blocked.toSorted(),
    liveAttached,
  };
}

async function findZfsNodePods(): Promise<ZfsNodePod[]> {
  const pods = await loadCoreApi().listNamespacedPod({
    namespace: NAMESPACE_OPENEBS,
    labelSelector: ZFS_NODE_LABEL,
  });
  return selectZfsNodePods(pods.items);
}

export function selectZfsNodePods(
  pods: readonly KubernetesNodePodCandidate[],
): ZfsNodePod[] {
  return selectRunningReadyNodePods(pods, {
    namespace: NAMESPACE_OPENEBS,
    labelSelector: ZFS_NODE_LABEL,
    resourceDescription: "openebs-zfs-localpv-node",
  });
}

async function listZfsOrphanSnapshots(
  nodePods: readonly ZfsNodePod[],
  liveBackups: readonly string[],
  liveZfsSnapshots: ReadonlySet<string>,
): Promise<VeleroOrphanDataset[]> {
  const datasets: VeleroOrphanDataset[] = [];
  for (const nodePod of nodePods) {
    Context.current().heartbeat({
      phase: "list-node-zfs",
      node: nodePod.node,
      pod: nodePod.pod,
    });
    const inventory = await kubectlExecInPod({
      namespace: NAMESPACE_OPENEBS,
      container: ZFS_NODE_CONTAINER,
      pod: nodePod.pod,
      command:
        "PATH=$PATH:/usr/local/sbin:/usr/sbin:/sbin zfs list -H -p -t filesystem,volume,snapshot -o name,type,used",
    });
    datasets.push(
      ...parseZfsInventory(
        nodePod.node,
        inventory,
        liveBackups,
        liveZfsSnapshots,
      ),
    );
  }
  return datasets.toSorted(
    (left, right) =>
      left.node.localeCompare(right.node) ||
      left.dataset.localeCompare(right.dataset),
  );
}

type MutableDatasetSummary = {
  node: string;
  pool: string;
  dataset: string;
  orphanCount: number;
  orphanBytes: number;
  liveCount: number;
  managedCount: number;
};

type ZfsInventoryRow = {
  name: string;
  type: "filesystem" | "snapshot" | "volume";
  used: number;
};

function parseZfsInventoryRow(
  node: string,
  rowNumber: number,
  line: string,
): ZfsInventoryRow {
  const fields = line.split("\t");
  if (fields.length !== 3) {
    throw new TypeError(
      `Malformed zfs list row ${String(rowNumber)} on ${node}: expected 3 tab-separated fields`,
    );
  }
  const [name, type, usedString] = fields;
  if (name === undefined || type === undefined || usedString === undefined) {
    throw new TypeError(
      `Malformed zfs list row ${String(rowNumber)} on ${node}: missing field`,
    );
  }
  if (type !== "filesystem" && type !== "snapshot" && type !== "volume") {
    throw new TypeError(`Unexpected ZFS object type on ${node}: ${type}`);
  }
  if (!/^\d+$/.test(usedString)) {
    throw new TypeError(
      `Malformed zfs list row ${String(rowNumber)} on ${node}: used bytes is not an integer`,
    );
  }
  const used = Number.parseInt(usedString, 10);
  if (!Number.isSafeInteger(used)) {
    throw new TypeError(
      `Malformed zfs list row ${String(rowNumber)} on ${node}: used bytes exceeds safe integer range`,
    );
  }
  return { name, type, used };
}

type ZfsSnapshotEntry = { dataset: string; snapshot: string; used: number };

function recordZfsInventoryRow(
  node: string,
  row: ZfsInventoryRow,
  datasets: Map<string, MutableDatasetSummary>,
  snapshots: ZfsSnapshotEntry[],
): void {
  if (row.type === "snapshot") {
    const separator = row.name.indexOf("@");
    if (separator <= 0 || separator === row.name.length - 1) {
      throw new TypeError(
        `Malformed ZFS snapshot name on ${node}: ${row.name}`,
      );
    }
    const dataset = row.name.slice(0, separator);
    if (dataset.includes("/pvc-")) {
      snapshots.push({
        dataset,
        snapshot: row.name.slice(separator + 1),
        used: row.used,
      });
    }
    return;
  }
  if (!row.name.includes("/pvc-")) return;
  const slash = row.name.indexOf("/");
  if (slash <= 0) {
    throw new TypeError(`Malformed PVC dataset name on ${node}: ${row.name}`);
  }
  if (datasets.has(row.name)) {
    throw new TypeError(`Duplicate PVC dataset row on ${node}: ${row.name}`);
  }
  datasets.set(row.name, {
    node,
    pool: row.name.slice(0, slash),
    dataset: row.name,
    orphanCount: 0,
    orphanBytes: 0,
    liveCount: 0,
    managedCount: 0,
  });
}

export function parseZfsInventory(
  node: string,
  inventory: string,
  liveBackups: readonly string[],
  liveZfsSnapshots: ReadonlySet<string> = new Set(),
): VeleroOrphanDataset[] {
  const liveSet = new Set(liveBackups);
  const datasets = new Map<string, MutableDatasetSummary>();
  const snapshots: ZfsSnapshotEntry[] = [];

  for (const [index, line] of inventory.split("\n").entries()) {
    if (line.trim().length === 0) continue;
    recordZfsInventoryRow(
      node,
      parseZfsInventoryRow(node, index + 1, line),
      datasets,
      snapshots,
    );
  }

  for (const snapshot of snapshots) {
    const dataset = datasets.get(snapshot.dataset);
    if (dataset === undefined) {
      throw new Error(
        `Snapshot ${snapshot.dataset}@${snapshot.snapshot} on ${node} has no dataset row`,
      );
    }
    if (
      /^(?:6hourly|daily|weekly|monthly)-backup(?:-v\d+)?-\d{14}$/.test(
        snapshot.snapshot,
      )
    ) {
      dataset.managedCount += 1;
    }
    if (
      liveSet.has(snapshot.snapshot) ||
      liveZfsSnapshots.has(snapshot.snapshot)
    ) {
      dataset.liveCount += 1;
    } else {
      dataset.orphanCount += 1;
      dataset.orphanBytes += snapshot.used;
    }
  }

  return [...datasets.values()].toSorted((left, right) =>
    left.dataset.localeCompare(right.dataset),
  );
}
