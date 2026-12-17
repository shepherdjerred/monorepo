import * as k8s from "@kubernetes/client-node";
import { model } from "#lib/k8s-model.ts";
import { Context } from "@temporalio/activity";
import { z } from "zod";
import { log } from "#observability/log.ts";
import type { MaintenanceRequest } from "#shared/ci-maintenance.ts";
import { CI_NAMESPACE } from "./ci-workspace-reaper.ts";

/**
 * Must match CI_WORKSPACE_GOLDEN_CONFIG_MAP and
 * CI_WORKSPACE_GOLDEN_SNAPSHOT_PREFIX in the homelab workspace clone policy.
 * The policy gives each new workspace claim the snapshot this map names.
 */
export const CI_WORKSPACE_GOLDEN_CONFIG_MAP = "ci-workspace-golden";
export const CI_WORKSPACE_GOLDEN_SNAPSHOT_PREFIX = "ci-workspace-golden-";
/** Must match WOODPECKER_WORKSPACE_GOLDEN_CLAIM in the homelab CI caches. */
export const CI_WORKSPACE_GOLDEN_CLAIM = "woodpecker-workspace-golden";
/**
 * Must match CI_WORKSPACE_VOLUME_SIZE in the homelab storage classes. Every
 * workspace claim requests exactly this, and the CSI provisioner refuses a
 * clone that requests less than its snapshot's restore size.
 */
export const CI_WORKSPACE_VOLUME_SIZE = "64Gi";
export const CI_WORKSPACE_VOLUME_BYTES = 64 * 1024 ** 3;
/**
 * The RAM pool's golden workspace (homelab `ci-ram-pool.ts`). Must match
 * CI_RAM_GOLDEN_CONFIG_MAP in the homelab workspace route,
 * CI_RAM_GOLDEN_SNAPSHOT_PREFIX in its clone policy,
 * WOODPECKER_WORKSPACE_GOLDEN_RAM_CLAIM in its CI caches, and
 * CI_RAM_WORKSPACE_VOLUME_SIZE and CI_RAM_GOLDEN_STORAGE_CLASS in its storage
 * classes. ZFS clones only within a pool, so RAM workspaces need their own.
 */
export const CI_RAM_GOLDEN_CONFIG_MAP = "ci-workspace-golden-ram";
export const CI_RAM_GOLDEN_SNAPSHOT_PREFIX = `${CI_WORKSPACE_GOLDEN_SNAPSHOT_PREFIX}ram-`;
export const CI_RAM_GOLDEN_CLAIM = "woodpecker-workspace-golden-ram";
export const CI_RAM_GOLDEN_STORAGE_CLASS = "ci-golden-ram";
export const CI_RAM_WORKSPACE_VOLUME_SIZE = "12Gi";
export const CI_RAM_WORKSPACE_VOLUME_BYTES = 12 * 1024 ** 3;
const SNAPSHOT_CLASS = "host-zfs-snapshot";
const SOURCE_ANNOTATION = "ci.sjer.red/source";
const SNAPSHOT_GROUP = "snapshot.storage.k8s.io";
const SNAPSHOT_VERSION = "v1";
const SNAPSHOT_PLURAL = "volumesnapshots";
const READY_POLL_MS = 5000;

/** One golden claim, its snapshots, and the clone parameter naming one. */
export type GoldenTarget = {
  /** How errors name it. */
  readonly title: string;
  readonly claim: string;
  /** The clone policy's parameter ConfigMap. */
  readonly configMap: string;
  readonly snapshotPrefix: string;
  /** Lists only this target's snapshots; the RAM prefix extends the NVMe one. */
  readonly snapshotLabel: string;
  /** The size every clone requests, so the size every snapshot must restore. */
  readonly volumeSize: string;
  readonly volumeBytes: number;
  /** Snapshots kept, the selected one included. */
  readonly retainedSnapshots: number;
  /**
   * Whether pruning also spares every snapshot a Pending or Bound claim still
   * names as its data source, however old.
   */
  readonly spareReferencedSnapshots: boolean;
};

/**
 * The selected snapshot and its predecessor are kept. Older ones are deleted;
 * ZFS holds each until the workspaces cloned from it are gone.
 */
export const NVME_GOLDEN: GoldenTarget = {
  title: "Golden workspace",
  claim: CI_WORKSPACE_GOLDEN_CLAIM,
  configMap: CI_WORKSPACE_GOLDEN_CONFIG_MAP,
  snapshotPrefix: CI_WORKSPACE_GOLDEN_SNAPSHOT_PREFIX,
  snapshotLabel: "ci.sjer.red/workspace-golden",
  volumeSize: CI_WORKSPACE_VOLUME_SIZE,
  volumeBytes: CI_WORKSPACE_VOLUME_BYTES,
  retainedSnapshots: 2,
  spareReferencedSnapshots: false,
};
/**
 * The selected RAM snapshot and its predecessor are kept, as on NVMe, and so
 * is any older one a Pending or Bound RAM claim still names. A claim admitted
 * just before a reseed's selection swap is provisioned from the snapshot it
 * was given; deleting that snapshot first would leave the claim, and its
 * workflow, hanging. Reseeding in place keeps the predecessor cheap: it holds
 * only the blocks the reseed changed.
 */
export const RAM_GOLDEN: GoldenTarget = {
  title: "RAM golden workspace",
  claim: CI_RAM_GOLDEN_CLAIM,
  configMap: CI_RAM_GOLDEN_CONFIG_MAP,
  snapshotPrefix: CI_RAM_GOLDEN_SNAPSHOT_PREFIX,
  snapshotLabel: "ci.sjer.red/workspace-golden-ram",
  volumeSize: CI_RAM_WORKSPACE_VOLUME_SIZE,
  volumeBytes: CI_RAM_WORKSPACE_VOLUME_BYTES,
  retainedSnapshots: 2,
  spareReferencedSnapshots: true,
};

/** Whether a snapshot name is one of this target's; RAM names extend NVMe's. */
export function ownsGoldenSnapshot(target: GoldenTarget, name: string) {
  return (
    name.startsWith(target.snapshotPrefix) &&
    (target.snapshotPrefix === CI_RAM_GOLDEN_SNAPSHOT_PREFIX ||
      !name.startsWith(CI_RAM_GOLDEN_SNAPSHOT_PREFIX))
  );
}

export type GoldenSnapshot = {
  name: string;
  createdAt: Date;
  ready: boolean;
  error: string | undefined;
  deleting: boolean;
  /** Bytes a clone must request at least; known once the snapshot is ready. */
  restoreBytes: number | undefined;
};

export type CiWorkspaceGoldenClient = {
  /** The golden claim's provisioned capacity, once bound. */
  claimCapacityBytes: () => Promise<number | undefined>;
  /** Creates the snapshot; one that already exists is left as it is. */
  createSnapshot: (name: string, source: string) => Promise<void>;
  getSnapshot: (name: string) => Promise<GoldenSnapshot | null>;
  listSnapshots: () => Promise<GoldenSnapshot[]>;
  /**
   * Snapshots that a Pending or Bound claim in the CI namespace names as its
   * `dataSource` or `dataSourceRef`.
   */
  referencedSnapshots: () => Promise<ReadonlySet<string>>;
  /** Deletes the snapshot; one already gone is not an error. */
  deleteSnapshot: (name: string) => Promise<void>;
  /** The snapshot the clone policy's parameter names, if any. */
  selectedSnapshot: () => Promise<string | undefined>;
  /**
   * Writes the clone parameter. `data` names the snapshot new workspaces
   * clone and its restore size; the policy clones only when that size is the
   * workspace size.
   */
  selectSnapshot: (
    name: string,
    source: string,
    data: Readonly<Record<string, string>>,
  ) => Promise<void>;
};

/** Stable per request, so a retried activity resumes the same snapshot. */
export function goldenSnapshotName(
  request: MaintenanceRequest,
  target: GoldenTarget = NVME_GOLDEN,
): string {
  return `${target.snapshotPrefix}${request.source.slice(0, 12)}-${request.requestId.slice(0, 8)}`;
}

/**
 * Golden snapshots to delete: all but the selected, its newest predecessors,
 * and any a claim still references.
 */
export function planGoldenPrune(
  snapshots: readonly GoldenSnapshot[],
  selected: string,
  target: GoldenTarget = NVME_GOLDEN,
  referenced: ReadonlySet<string> = new Set(),
): string[] {
  const live = snapshots
    .filter(
      (snapshot) =>
        !snapshot.deleting && ownsGoldenSnapshot(target, snapshot.name),
    )
    .toSorted(
      (a, b) =>
        b.createdAt.getTime() - a.createdAt.getTime() ||
        a.name.localeCompare(b.name),
    );
  const kept = new Set([
    selected,
    ...live
      .filter((snapshot) => snapshot.name !== selected)
      .slice(0, target.retainedSnapshots - 1)
      .map((snapshot) => snapshot.name),
  ]);
  return live
    .filter(
      (snapshot) => !kept.has(snapshot.name) && !referenced.has(snapshot.name),
    )
    .map((snapshot) => snapshot.name);
}

export type PublishOptions = {
  readonly target: GoldenTarget;
  readonly wait: (ms: number) => Promise<void>;
  readonly heartbeat: (progress: Record<string, unknown>) => void;
  /** Parameter entries beside `snapshot` and `restoreSize`. */
  readonly data?: Readonly<Record<string, string>>;
};

/**
 * Waits for the driver to report the snapshot ready. A ready snapshot of the
 * wrong size is never selected: unless it is somehow already selected, it is
 * deleted so the next attempt recreates it from the resized claim.
 */
async function awaitReadySnapshot(
  client: CiWorkspaceGoldenClient,
  name: string,
  { target, wait, heartbeat }: PublishOptions,
): Promise<void> {
  for (;;) {
    const snapshot = await client.getSnapshot(name);
    if (snapshot === null)
      throw new Error(`${target.title} snapshot ${name} disappeared`);
    if (snapshot.deleting)
      throw new Error(
        `${target.title} snapshot ${name} is still being deleted`,
      );
    if (snapshot.error !== undefined)
      throw new Error(
        `${target.title} snapshot ${name} failed: ${snapshot.error}`,
      );
    if (snapshot.ready) {
      if (snapshot.restoreBytes === target.volumeBytes) return;
      if ((await client.selectedSnapshot()) !== name)
        await client.deleteSnapshot(name);
      throw new Error(
        `${target.title} snapshot ${name} restores ${String(snapshot.restoreBytes)} bytes, not the ${target.volumeBytes.toString()} every workspace requests`,
      );
    }
    heartbeat({ snapshot: name, ready: false });
    await wait(READY_POLL_MS);
  }
}

/**
 * Snapshots a golden claim the maintenance publisher just refreshed, waits
 * for the driver to report it ready, selects it, and deletes superseded
 * snapshots. Selecting only a ready snapshot keeps new workspace claims from
 * waiting on one.
 */
export async function publishTargetSnapshot(
  client: CiWorkspaceGoldenClient,
  request: MaintenanceRequest,
  options: PublishOptions,
): Promise<{ snapshot: string; deleted: string[] }> {
  const { target, heartbeat } = options;
  const name = goldenSnapshotName(request, target);
  // A claim still growing to the workspace size would be snapshotted at its
  // old, smaller size; wait for the resize instead.
  const capacity = await client.claimCapacityBytes();
  if (capacity !== target.volumeBytes)
    throw new Error(
      `${target.title} claim holds ${String(capacity)} bytes, not ${target.volumeBytes.toString()}; waiting for it to resize`,
    );
  await client.createSnapshot(name, request.source);
  await awaitReadySnapshot(client, name, options);
  await client.selectSnapshot(name, request.source, {
    snapshot: name,
    restoreSize: target.volumeSize,
    ...options.data,
  });
  const referenced = target.spareReferencedSnapshots
    ? await client.referencedSnapshots()
    : new Set<string>();
  const deleted = planGoldenPrune(
    await client.listSnapshots(),
    name,
    target,
    referenced,
  );
  for (const stale of deleted) {
    await client.deleteSnapshot(stale);
    heartbeat({ deleted: stale });
  }
  return { snapshot: name, deleted };
}

/** Publishes the NVMe golden claim, which `ci-workspace` claims clone. */
export async function publishGoldenSnapshot(
  client: CiWorkspaceGoldenClient,
  request: MaintenanceRequest,
  wait: (ms: number) => Promise<void>,
  heartbeat: (progress: Record<string, unknown>) => void = () => {
    // No-op outside an Activity.
  },
): Promise<{ snapshot: string; deleted: string[] }> {
  return publishTargetSnapshot(client, request, {
    target: NVME_GOLDEN,
    wait,
    heartbeat,
  });
}

const SnapshotSchema = z.object({
  metadata: z.object({
    name: z.string(),
    creationTimestamp: z.string(),
    deletionTimestamp: z.string().optional(),
  }),
  status: z
    .object({
      readyToUse: z.boolean().optional(),
      restoreSize: z.string().optional(),
      error: z.object({ message: z.string().optional() }).optional(),
    })
    .optional(),
});

function toSnapshot(value: unknown): GoldenSnapshot {
  const parsed = SnapshotSchema.parse(value);
  return {
    name: parsed.metadata.name,
    createdAt: new Date(parsed.metadata.creationTimestamp),
    ready: parsed.status?.readyToUse === true,
    error:
      parsed.status?.error === undefined
        ? undefined
        : (parsed.status.error.message ?? "unknown error"),
    deleting: parsed.metadata.deletionTimestamp !== undefined,
    restoreBytes:
      parsed.status?.restoreSize === undefined
        ? undefined
        : quantityBytes(parsed.status.restoreSize),
  };
}

const QUANTITY_UNITS: Record<string, number> = {
  "": 1,
  k: 1e3,
  M: 1e6,
  G: 1e9,
  T: 1e12,
  Ki: 1024,
  Mi: 1024 ** 2,
  Gi: 1024 ** 3,
  Ti: 1024 ** 4,
};

/** Kubernetes quantities as the snapshot controller writes a restore size. */
export function quantityBytes(quantity: string): number {
  const match = /^(\d+)([kMGT]|[KMGT]i)?$/u.exec(quantity);
  const unit = QUANTITY_UNITS[match?.[2] ?? ""];
  if (unit === undefined || match?.[1] === undefined)
    throw new Error(`Unsupported snapshot restore size ${quantity}`);
  return Number(match[1]) * unit;
}

const REFERENCING_CLAIM_PHASES: ReadonlySet<string> = new Set([
  "Pending",
  "Bound",
]);

/**
 * Snapshot names Pending or Bound claims use as a data source. A claim not yet
 * given a phase is new, so Pending.
 */
export function snapshotsReferencedBy(
  claims: readonly k8s.V1PersistentVolumeClaim[],
): Set<string> {
  const names = new Set<string>();
  for (const claim of claims) {
    const phase = claim.status?.phase ?? "Pending";
    if (!REFERENCING_CLAIM_PHASES.has(phase)) continue;
    for (const source of [claim.spec?.dataSource, claim.spec?.dataSourceRef])
      if (
        source?.kind === "VolumeSnapshot" &&
        source.apiGroup === SNAPSHOT_GROUP
      )
        names.add(source.name);
  }
  return names;
}

export function apiCode(error: unknown): number | undefined {
  return error instanceof k8s.ApiException ? error.code : undefined;
}

const SNAPSHOT_LOCATION = {
  group: SNAPSHOT_GROUP,
  version: SNAPSHOT_VERSION,
  namespace: CI_NAMESPACE,
  plural: SNAPSHOT_PLURAL,
};

/** The snapshot new workspaces clone, the source it was built from, and its age. */
export type GoldenSelection = {
  snapshot: string;
  /** The `ci.sjer.red/source` commit the selection records. */
  source: string | undefined;
  /** Undefined when the selected snapshot no longer exists. */
  snapshotCreatedAt: Date | undefined;
};

/**
 * Reads the clone policy's selected golden snapshot. Null means no snapshot
 * is selected, so new workspaces clone nothing.
 */
export async function readCiWorkspaceGoldenSelection(
  objects: k8s.CustomObjectsApi,
  core: k8s.CoreV1Api,
): Promise<GoldenSelection | null> {
  let selection: k8s.V1ConfigMap;
  try {
    selection = await core.readNamespacedConfigMap({
      name: CI_WORKSPACE_GOLDEN_CONFIG_MAP,
      namespace: CI_NAMESPACE,
    });
  } catch (error: unknown) {
    if (apiCode(error) === 404) return null;
    throw error;
  }
  const snapshot = selection.data?.["snapshot"];
  if (snapshot === undefined) return null;
  let snapshotCreatedAt: Date | undefined;
  try {
    snapshotCreatedAt = toSnapshot(
      await objects.getNamespacedCustomObject({
        ...SNAPSHOT_LOCATION,
        name: snapshot,
      }),
    ).createdAt;
  } catch (error: unknown) {
    if (apiCode(error) !== 404) throw error;
  }
  return {
    snapshot,
    source: selection.metadata?.annotations?.[SOURCE_ANNOTATION],
    snapshotCreatedAt,
  };
}

export function kubernetesCiWorkspaceGoldenClient(
  objects: k8s.CustomObjectsApi,
  core: k8s.CoreV1Api,
  target: GoldenTarget = NVME_GOLDEN,
): CiWorkspaceGoldenClient {
  const location = SNAPSHOT_LOCATION;
  return {
    async createSnapshot(name, source) {
      try {
        await objects.createNamespacedCustomObject({
          ...location,
          body: {
            apiVersion: `${SNAPSHOT_GROUP}/${SNAPSHOT_VERSION}`,
            kind: "VolumeSnapshot",
            metadata: {
              name,
              namespace: CI_NAMESPACE,
              labels: { [target.snapshotLabel]: "true" },
              annotations: { [SOURCE_ANNOTATION]: source },
            },
            spec: {
              volumeSnapshotClassName: SNAPSHOT_CLASS,
              source: { persistentVolumeClaimName: target.claim },
            },
          },
        });
      } catch (error: unknown) {
        if (apiCode(error) !== 409) throw error;
      }
    },
    async claimCapacityBytes() {
      const claim = await core.readNamespacedPersistentVolumeClaim({
        name: target.claim,
        namespace: CI_NAMESPACE,
      });
      const capacity = claim.status?.capacity?.["storage"];
      return capacity === undefined ? undefined : quantityBytes(capacity);
    },
    async selectedSnapshot() {
      try {
        const current = await core.readNamespacedConfigMap({
          name: target.configMap,
          namespace: CI_NAMESPACE,
        });
        return current.data?.["snapshot"];
      } catch (error: unknown) {
        if (apiCode(error) === 404) return;
        throw error;
      }
    },
    async getSnapshot(name) {
      try {
        return toSnapshot(
          await objects.getNamespacedCustomObject({ ...location, name }),
        );
      } catch (error: unknown) {
        if (apiCode(error) === 404) return null;
        throw error;
      }
    },
    async listSnapshots() {
      const response = z.object({ items: z.array(z.unknown()) }).parse(
        await objects.listNamespacedCustomObject({
          ...location,
          labelSelector: `${target.snapshotLabel}=true`,
        }),
      );
      return response.items.map((item) => toSnapshot(item));
    },
    async referencedSnapshots() {
      const claims = await core.listNamespacedPersistentVolumeClaim({
        namespace: CI_NAMESPACE,
      });
      return snapshotsReferencedBy(claims.items);
    },
    async deleteSnapshot(name) {
      try {
        await objects.deleteNamespacedCustomObject({ ...location, name });
      } catch (error: unknown) {
        if (apiCode(error) !== 404) throw error;
      }
    },
    async selectSnapshot(_name, source, data) {
      const metadata = (resourceVersion?: string) =>
        model(k8s.V1ObjectMeta, {
          name: target.configMap,
          namespace: CI_NAMESPACE,
          annotations: { [SOURCE_ANNOTATION]: source },
          ...(resourceVersion === undefined ? {} : { resourceVersion }),
        });
      let current: k8s.V1ConfigMap | undefined;
      try {
        current = await core.readNamespacedConfigMap({
          name: target.configMap,
          namespace: CI_NAMESPACE,
        });
      } catch (error: unknown) {
        if (apiCode(error) !== 404) throw error;
      }
      if (current === undefined) {
        await core.createNamespacedConfigMap({
          namespace: CI_NAMESPACE,
          body: model(k8s.V1ConfigMap, {
            metadata: metadata(),
            data: { ...data },
          }),
        });
        return;
      }
      // The read's resourceVersion makes a concurrent writer fail, not lose.
      const resourceVersion = current.metadata?.resourceVersion;
      if (resourceVersion === undefined)
        throw new Error(`${target.title} ConfigMap has no resourceVersion`);
      await core.replaceNamespacedConfigMap({
        name: target.configMap,
        namespace: CI_NAMESPACE,
        body: model(k8s.V1ConfigMap, {
          metadata: metadata(resourceVersion),
          data: { ...data },
        }),
      });
    },
  };
}

export type CiWorkspaceGoldenActivities = typeof ciWorkspaceGoldenActivities;

export const ciWorkspaceGoldenActivities = {
  async publishCiWorkspaceGoldenSnapshot(
    request: MaintenanceRequest,
  ): Promise<{ snapshot: string; deleted: string[] }> {
    const kc = new k8s.KubeConfig();
    kc.loadFromCluster();
    const context = Context.current();
    const result = await publishGoldenSnapshot(
      kubernetesCiWorkspaceGoldenClient(
        kc.makeApiClient(k8s.CustomObjectsApi),
        kc.makeApiClient(k8s.CoreV1Api),
      ),
      request,
      (ms) => context.sleep(ms),
      (progress) => {
        context.heartbeat(progress);
      },
    );
    log("info", "CI workspace golden snapshot selected", result);
    return result;
  },
};
