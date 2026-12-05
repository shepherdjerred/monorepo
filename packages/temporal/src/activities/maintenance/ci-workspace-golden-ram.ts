import * as k8s from "@kubernetes/client-node";
import { Context } from "@temporalio/activity";
import { model } from "#lib/k8s-model.ts";
import { log } from "#observability/log.ts";
import { ciWorkspaceGoldenRamEnabled } from "#config/ci-maintenance.ts";
import type {
  MaintenanceCandidate,
  MaintenanceRequest,
} from "#shared/ci-maintenance.ts";
import { CI_NAMESPACE } from "./ci-workspace-reaper.ts";
import {
  apiCode,
  CI_RAM_GOLDEN_CLAIM,
  CI_RAM_GOLDEN_STORAGE_CLASS,
  CI_RAM_WORKSPACE_VOLUME_SIZE,
  CI_WORKSPACE_GOLDEN_CONFIG_MAP,
  kubernetesCiWorkspaceGoldenClient,
  NVME_GOLDEN,
  ownsGoldenSnapshot,
  publishTargetSnapshot,
  RAM_GOLDEN,
  type CiWorkspaceGoldenClient,
} from "./ci-workspace-golden.ts";

/**
 * Must match CI_WORKSPACE_ROUTE_CONFIG_MAP in the homelab workspace route. The
 * `ci-ram-pool` publisher writes the pool's route state and GUID there.
 */
export const CI_WORKSPACE_ROUTE_CONFIG_MAP = "ci-workspace-route";
/** The RAM pool generation the RAM golden claim was provisioned on. */
export const CI_RAM_POOL_GUID_ANNOTATION = "ci.sjer.red/ram-pool-guid";
/** Must match DISPOSABLE_CACHE_LABELS in the homelab CI caches. */
const DISPOSABLE_LABELS = {
  "velero.io/backup": "disabled",
  "velero.io/exclude-from-backup": "true",
} as const;
/** The publisher writes these only for an ONLINE pool with a fresh status. */
const POOL_ONLINE_STATES: ReadonlySet<string> = new Set([
  "ready",
  "full",
  "seeding",
]);
const DELETE_POLL_MS = 5000;

export type WorkspaceRoute = {
  state: string | undefined;
  poolGuid: string | undefined;
};

/** The live RAM pool's GUID, when the route says the pool is ONLINE. */
export function livePoolGuid(route: WorkspaceRoute): string | undefined {
  if (route.state === undefined || !POOL_ONLINE_STATES.has(route.state))
    return undefined;
  return route.poolGuid === "" ? undefined : route.poolGuid;
}

/**
 * The RAM golden seed, when there is an NVMe golden to copy and an ONLINE pool
 * to copy it into. Its fingerprint names both, so the RAM golden is seeded
 * again exactly when the NVMe golden is refreshed or the pool is recreated, as
 * on every reboot. `source` is the NVMe golden candidate's: submission
 * requires it to be the newest verified main commit.
 */
export function planGoldenRamCandidate(
  source: string,
  nvmeSnapshot: string | undefined,
  route: WorkspaceRoute,
): MaintenanceCandidate | null {
  const poolGuid = livePoolGuid(route);
  if (
    poolGuid === undefined ||
    nvmeSnapshot === undefined ||
    !ownsGoldenSnapshot(NVME_GOLDEN, nvmeSnapshot)
  )
    return null;
  return {
    kind: "workspace-golden-ram",
    source,
    fingerprint: `${nvmeSnapshot}@${poolGuid}`,
    frozen: false,
  };
}

/**
 * The RAM seed candidate, offered only while RAM workspaces are enabled: with
 * routing off nothing clones the RAM golden, so it is not seeded and the
 * cluster is not read.
 */
export async function inspectGoldenRam(
  source: string,
  enabled: () => Promise<boolean>,
  client: () => Pick<CiRamGoldenClaimClient, "nvmeSnapshot" | "route">,
): Promise<MaintenanceCandidate | null> {
  if (!(await enabled())) return null;
  const cluster = client();
  const [nvmeSnapshot, route] = await Promise.all([
    cluster.nvmeSnapshot(),
    cluster.route(),
  ]);
  return planGoldenRamCandidate(source, nvmeSnapshot, route);
}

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
};
export type CiRamGoldenClient = CiWorkspaceGoldenClient &
  CiRamGoldenClaimClient;

function requireLivePoolGuid(route: WorkspaceRoute): string {
  const poolGuid = livePoolGuid(route);
  if (poolGuid === undefined)
    throw new Error(
      `The RAM pool is not ONLINE (workspace route state ${route.state ?? "missing"}); no RAM golden claim until it is`,
    );
  return poolGuid;
}

/**
 * Makes the RAM golden claim belong to the live pool before a seed writes it.
 * A claim from an earlier pool lost its dataset with that pool, as after every
 * reboot, so it is deleted and created again. Temporal owns this claim rather
 * than ArgoCD, which could not tell a stale claim from a current one.
 */
export async function ensureGoldenRamClaim(
  client: CiRamGoldenClaimClient,
  wait: (ms: number) => Promise<void>,
  heartbeat: (progress: Record<string, unknown>) => void,
): Promise<{ poolGuid: string; action: "kept" | "created" | "replaced" }> {
  const poolGuid = requireLivePoolGuid(await client.route());
  let claim = await client.readClaim();
  if (claim !== null && !claim.deleting && claim.poolGuid === poolGuid)
    return { poolGuid, action: "kept" };
  const action = claim === null ? "created" : "replaced";
  if (claim !== null && !claim.deleting) await client.deleteClaim();
  while (claim !== null) {
    heartbeat({ claim: CI_RAM_GOLDEN_CLAIM, deletingPool: claim.poolGuid });
    await wait(DELETE_POLL_MS);
    claim = await client.readClaim();
  }
  await client.createClaim(poolGuid);
  return { poolGuid, action };
}

export type GoldenRamPublication =
  | { snapshot: string; deleted: string[]; poolGuid: string }
  | { abandoned: string };

/**
 * Snapshots the RAM golden claim a seed just wrote and selects it with the
 * pool GUID it was taken on; the route publisher reports `ready` only while
 * that GUID is the live pool's. A claim from an earlier pool has nothing left
 * to snapshot, so its publication is abandoned and the next tick seeds again.
 */
export async function publishGoldenRamSnapshot(
  client: CiRamGoldenClient,
  request: MaintenanceRequest,
  wait: (ms: number) => Promise<void>,
  heartbeat: (progress: Record<string, unknown>) => void,
): Promise<GoldenRamPublication> {
  const live = requireLivePoolGuid(await client.route());
  const claim = await client.readClaim();
  if (claim === null || claim.deleting || claim.poolGuid !== live)
    return {
      abandoned: `${CI_RAM_GOLDEN_CLAIM} belongs to pool ${claim?.poolGuid ?? "none"}, not the live pool ${live}`,
    };
  const published = await publishTargetSnapshot(client, request, {
    target: RAM_GOLDEN,
    wait,
    heartbeat,
    data: { poolGuid: claim.poolGuid },
  });
  return { ...published, poolGuid: claim.poolGuid };
}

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
      return { state: data["state"], poolGuid: data["poolGuid"] };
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

function clusterClient(): CiRamGoldenClient {
  const kc = new k8s.KubeConfig();
  kc.loadFromCluster();
  return kubernetesCiRamGoldenClient(
    kc.makeApiClient(k8s.CustomObjectsApi),
    kc.makeApiClient(k8s.CoreV1Api),
  );
}

export type CiWorkspaceGoldenRamActivities =
  typeof ciWorkspaceGoldenRamActivities;

export const ciWorkspaceGoldenRamActivities = {
  async inspectCiWorkspaceGoldenRam(
    source: string,
  ): Promise<MaintenanceCandidate | null> {
    return inspectGoldenRam(source, ciWorkspaceGoldenRamEnabled, clusterClient);
  },
  async ensureCiWorkspaceGoldenRamClaim(): Promise<{
    poolGuid: string;
    action: "kept" | "created" | "replaced";
  }> {
    const context = Context.current();
    const result = await ensureGoldenRamClaim(
      clusterClient(),
      (ms) => context.sleep(ms),
      (progress) => {
        context.heartbeat(progress);
      },
    );
    if (result.action !== "kept")
      log("info", "CI RAM golden workspace claim provisioned", result);
    return result;
  },
  async publishCiWorkspaceGoldenRamSnapshot(
    request: MaintenanceRequest,
  ): Promise<GoldenRamPublication> {
    const context = Context.current();
    const result = await publishGoldenRamSnapshot(
      clusterClient(),
      request,
      (ms) => context.sleep(ms),
      (progress) => {
        context.heartbeat(progress);
      },
    );
    log(
      "info",
      "abandoned" in result
        ? "CI RAM golden workspace snapshot abandoned"
        : "CI RAM golden workspace snapshot selected",
      result,
    );
    return result;
  },
};
