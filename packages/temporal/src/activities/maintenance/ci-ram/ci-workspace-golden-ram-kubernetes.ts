import * as k8s from "@kubernetes/client-node";
import { model } from "#lib/k8s-model.ts";
import type { WorkspaceRoute } from "#shared/ci-ram/ci-workspace-route.ts";
import { CI_WORKSPACE_ROUTE_CONFIG_MAP } from "#shared/ci-ram/ci-workspace-route.ts";
import {
  CI_NAMESPACE,
  CI_RAM_WORKSPACE_STORAGE_CLASS,
} from "#activities/maintenance/ci-workspace-reaper.ts";
import {
  apiCode,
  CI_RAM_GOLDEN_CLAIM,
  CI_RAM_GOLDEN_CONFIG_MAP,
  CI_RAM_GOLDEN_STORAGE_CLASS,
  CI_RAM_WORKSPACE_VOLUME_SIZE,
  CI_WORKSPACE_GOLDEN_CONFIG_MAP,
  kubernetesCiWorkspaceGoldenClient,
  RAM_GOLDEN,
  type CiWorkspaceGoldenClient,
} from "#activities/maintenance/ci-workspace-golden.ts";

/** The RAM pool generation the RAM golden claim was provisioned on. */
export const CI_RAM_POOL_GUID_ANNOTATION = "ci.sjer.red/ram-pool-guid";
/** Must match DISPOSABLE_CACHE_LABELS in the homelab CI caches. */
const DISPOSABLE_LABELS = {
  "velero.io/backup": "disabled",
  "velero.io/exclude-from-backup": "true",
} as const;

export type GoldenRamClaim = {
  /** The pool GUID annotation, if the claim has one. */
  poolGuid: string | undefined;
  deleting: boolean;
};

export type CiRamGoldenClaimClient = {
  /** The NVMe golden snapshot the NVMe clone parameter names, if any. */
  nvmeSnapshot: () => Promise<string | undefined>;
  route: () => Promise<WorkspaceRoute>;
  readClaim: () => Promise<GoldenRamClaim | null>;
  /** Deletes the claim; one already gone is not an error. */
  deleteClaim: () => Promise<void>;
  /** Creates the claim on a pool; one that already exists is left as it is. */
  createClaim: (poolGuid: string) => Promise<void>;
  /** Withdraws exactly the selection that was read; another writer wins. */
  clearSelectedSnapshot: (expected: string) => Promise<void>;
  /** Server dry run through the production admission binding after fallback. */
  probeFallback: () => Promise<{
    storageClass: string | undefined;
    storage: string | undefined;
    source: string | undefined;
    sourceRef: string | undefined;
    route: string | undefined;
    state: string | undefined;
  }>;
};
export type CiRamGoldenClient = CiWorkspaceGoldenClient &
  CiRamGoldenClaimClient;

export function kubernetesCiRamGoldenClient(
  objects: k8s.CustomObjectsApi,
  core: k8s.CoreV1Api,
): CiRamGoldenClient {
  const configMapData = async (name: string) => {
    try {
      const map = await core.readNamespacedConfigMap({
        name,
        namespace: CI_NAMESPACE,
      });
      return map.data ?? {};
    } catch (error: unknown) {
      if (apiCode(error) === 404) return {};
      throw error;
    }
  };
  const claimName = { name: CI_RAM_GOLDEN_CLAIM, namespace: CI_NAMESPACE };
  return {
    ...kubernetesCiWorkspaceGoldenClient(objects, core, RAM_GOLDEN),
    async nvmeSnapshot() {
      const data = await configMapData(CI_WORKSPACE_GOLDEN_CONFIG_MAP);
      return data["snapshot"];
    },
    async route() {
      const data = await configMapData(CI_WORKSPACE_ROUTE_CONFIG_MAP);
      return {
        state: data["state"],
        poolGuid: data["poolGuid"],
        publishedAt: data["publishedAt"],
        freeBytes: data["freeBytes"],
      };
    },
    async clearSelectedSnapshot(expected) {
      let current: k8s.V1ConfigMap;
      try {
        current = await core.readNamespacedConfigMap({
          name: CI_RAM_GOLDEN_CONFIG_MAP,
          namespace: CI_NAMESPACE,
        });
      } catch (error: unknown) {
        if (apiCode(error) === 404) return;
        throw error;
      }
      const selected = current.data?.["snapshot"];
      if (selected === undefined || selected === "") return;
      if (selected !== expected)
        throw new Error(
          `RAM golden selection changed from ${expected} to ${selected}`,
        );
      const resourceVersion = current.metadata?.resourceVersion;
      if (resourceVersion === undefined)
        throw new Error("RAM golden ConfigMap has no resourceVersion");
      await core.replaceNamespacedConfigMap({
        name: CI_RAM_GOLDEN_CONFIG_MAP,
        namespace: CI_NAMESPACE,
        body: model(k8s.V1ConfigMap, {
          metadata: model(k8s.V1ObjectMeta, {
            name: CI_RAM_GOLDEN_CONFIG_MAP,
            namespace: CI_NAMESPACE,
            resourceVersion,
            ...(current.metadata?.annotations === undefined
              ? {}
              : { annotations: current.metadata.annotations }),
            ...(current.metadata?.labels === undefined
              ? {}
              : { labels: current.metadata.labels }),
          }),
          data: { ...current.data, snapshot: "" },
        }),
      });
    },
    async probeFallback() {
      const claim = await core.createNamespacedPersistentVolumeClaim({
        namespace: CI_NAMESPACE,
        dryRun: "All",
        body: model(k8s.V1PersistentVolumeClaim, {
          metadata: model(k8s.V1ObjectMeta, {
            name: `ci-ram-golden-probe-${crypto.randomUUID()}`,
            namespace: CI_NAMESPACE,
          }),
          spec: model(k8s.V1PersistentVolumeClaimSpec, {
            accessModes: ["ReadWriteMany"],
            storageClassName: CI_RAM_WORKSPACE_STORAGE_CLASS,
            resources: model(k8s.V1VolumeResourceRequirements, {
              requests: { storage: CI_RAM_WORKSPACE_VOLUME_SIZE },
            }),
          }),
        }),
      });
      return {
        storageClass: claim.spec?.storageClassName,
        storage: claim.spec?.resources?.requests?.["storage"],
        source: claim.spec?.dataSource?.name,
        sourceRef: claim.spec?.dataSourceRef?.name,
        route: claim.metadata?.labels?.["ci.sjer.red/workspace-route"],
        state: claim.metadata?.labels?.["ci.sjer.red/workspace-route-state"],
      };
    },
    async readClaim() {
      try {
        const claim = await core.readNamespacedPersistentVolumeClaim(claimName);
        return {
          poolGuid: claim.metadata?.annotations?.[CI_RAM_POOL_GUID_ANNOTATION],
          deleting: claim.metadata?.deletionTimestamp !== undefined,
        };
      } catch (error: unknown) {
        if (apiCode(error) === 404) return null;
        throw error;
      }
    },
    async deleteClaim() {
      try {
        await core.deleteNamespacedPersistentVolumeClaim(claimName);
      } catch (error: unknown) {
        if (apiCode(error) !== 404) throw error;
      }
    },
    async createClaim(poolGuid) {
      try {
        await core.createNamespacedPersistentVolumeClaim({
          namespace: CI_NAMESPACE,
          body: model(k8s.V1PersistentVolumeClaim, {
            metadata: model(k8s.V1ObjectMeta, {
              ...claimName,
              labels: { ...DISPOSABLE_LABELS },
              annotations: { [CI_RAM_POOL_GUID_ANNOTATION]: poolGuid },
            }),
            spec: model(k8s.V1PersistentVolumeClaimSpec, {
              accessModes: ["ReadWriteMany"],
              storageClassName: CI_RAM_GOLDEN_STORAGE_CLASS,
              resources: model(k8s.V1VolumeResourceRequirements, {
                requests: { storage: CI_RAM_WORKSPACE_VOLUME_SIZE },
              }),
            }),
          }),
        });
      } catch (error: unknown) {
        // A retried create after a lost response; the next ensure verifies it.
        if (apiCode(error) !== 409) throw error;
      }
    },
  };
}

export function clusterClient(): CiRamGoldenClient {
  const kc = new k8s.KubeConfig();
  kc.loadFromCluster();
  return kubernetesCiRamGoldenClient(
    kc.makeApiClient(k8s.CustomObjectsApi),
    kc.makeApiClient(k8s.CoreV1Api),
  );
}
