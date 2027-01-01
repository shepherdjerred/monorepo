import { Context } from "@temporalio/activity";
import { log } from "#observability/log.ts";
import { ciWorkspaceGoldenRamEnabled } from "#config/ci-maintenance.ts";
import type {
  GoldenRamSeedPreflight,
  GoldenRamSeedPreparation,
  MaintenanceCandidate,
  MaintenanceRequest,
} from "#shared/ci-maintenance.ts";
import {
  livePoolGuid,
  type WorkspaceRoute,
} from "#shared/ci-ram/ci-workspace-route.ts";
import { CI_WORKSPACE_STORAGE_CLASS } from "#activities/maintenance/ci-workspace-reaper.ts";
import {
  CI_RAM_GOLDEN_CLAIM,
  CI_WORKSPACE_VOLUME_SIZE,
  NVME_GOLDEN,
  ownsGoldenSnapshot,
  publishTargetSnapshot,
  RAM_GOLDEN,
} from "#activities/maintenance/ci-workspace-golden.ts";
import {
  clusterClient,
  type CiRamGoldenClaimClient,
  type CiRamGoldenClient,
} from "./ci-workspace-golden-ram-kubernetes.ts";
import {
  awaitReclaimedSpace,
  DELETE_POLL_MS,
  ROUTE_POLL_ATTEMPTS,
  routeEpoch,
} from "./ci-workspace-golden-ram-space.ts";
import { retireGoldenSnapshots } from "./ci-workspace-golden-ram-retirement.ts";

function nvmeGoldenSnapshot(snapshot: string | undefined): string | undefined {
  return snapshot !== undefined && ownsGoldenSnapshot(NVME_GOLDEN, snapshot)
    ? snapshot
    : undefined;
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
  selected: string | undefined,
  route: WorkspaceRoute,
): MaintenanceCandidate | null {
  const poolGuid = livePoolGuid(route);
  const nvmeSnapshot = nvmeGoldenSnapshot(selected);
  if (poolGuid === undefined || nvmeSnapshot === undefined) return null;
  return {
    kind: "workspace-golden-ram",
    source,
    fingerprint: `${nvmeSnapshot}@${poolGuid}`,
    frozen: false,
  };
}

/**
 * Offers a candidate when RAM golden seeding is enabled. When seeding is off,
 * inspection returns before reading the cluster.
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

async function awaitFallbackRoute(
  client: CiRamGoldenClient,
  options: {
    poolGuid: string;
    beforeEpoch: number;
    selected: string | undefined;
    wait: (ms: number) => Promise<void>;
    heartbeat: (progress: Record<string, unknown>) => void;
  },
): Promise<string | undefined> {
  for (let attempt = 0; attempt < ROUTE_POLL_ATTEMPTS; attempt++) {
    const route = await client.route();
    if (
      route.poolGuid !== options.poolGuid ||
      livePoolGuid(route) === undefined
    )
      return "RAM pool changed while preparing seed";
    if (
      route.state === "seeding" &&
      (routeEpoch(route) ?? 0) > options.beforeEpoch
    )
      return undefined;
    options.heartbeat({
      route: route.state,
      selectedSnapshot: options.selected,
    });
    await options.wait(DELETE_POLL_MS);
  }
  return "RAM route has not published NVMe fallback for the seed";
}

async function verifyAdmissionFallback(
  client: CiRamGoldenClient,
  expectedSnapshot: string | undefined,
): Promise<string | undefined> {
  // Admission parameter caches may lag a ConfigMap read. Prove the API server
  // actually mutates a production-shaped RAM claim to the NVMe golden before
  // retiring the snapshot a stale admission decision could still name.
  const nvmeSnapshot = nvmeGoldenSnapshot(await client.nvmeSnapshot());
  if (nvmeSnapshot === undefined) return "NVMe golden snapshot is unavailable";
  if (expectedSnapshot !== undefined && nvmeSnapshot !== expectedSnapshot)
    return "NVMe golden snapshot changed during seed preparation";
  const probe = await client.probeFallback();
  if (
    probe.storageClass !== CI_WORKSPACE_STORAGE_CLASS ||
    probe.storage !== CI_WORKSPACE_VOLUME_SIZE ||
    probe.source !== nvmeSnapshot ||
    probe.sourceRef !== nvmeSnapshot ||
    probe.route !== "nvme-degraded" ||
    probe.state !== "seeding"
  )
    return "API admission has not observed the NVMe fallback";
  return undefined;
}

// Advisory only. A new clone can arrive before withdrawal, so retirement
// must always read the references again after proving fallback.
async function keepServingReason(
  client: CiRamGoldenClient,
  preflight: GoldenRamSeedPreflight,
  selected: string | undefined,
  route: WorkspaceRoute,
): Promise<string | undefined> {
  if (
    selected === undefined ||
    selected === "" ||
    !preflight.allowDeferral ||
    route.state === "seeding"
  )
    return undefined;
  if (preflight.refreshDue) return "NVMe golden refresh is due";
  const references = await client.referencedSnapshots();
  return [...references].some((name) => ownsGoldenSnapshot(RAM_GOLDEN, name))
    ? "RAM golden clones still active"
    : undefined;
}

/**
 * Makes room for an in-place RAM golden refresh. A large golden plus its old
 * snapshot can exceed the 12Gi claim quota. Withdraw selection, prove new
 * claims route to NVMe, let old clone references drain, then retire snapshots.
 * A restart can repeat each stage safely and leaves NVMe fallback active.
 */
export async function prepareGoldenRamSeed(
  client: CiRamGoldenClient,
  wait: (ms: number) => Promise<void>,
  heartbeat: (progress: Record<string, unknown>) => void,
  preflight?: GoldenRamSeedPreflight,
): Promise<GoldenRamSeedPreparation> {
  const initialRoute = await client.route();
  const poolGuid = requireLivePoolGuid(initialRoute);
  const beforeEpoch = routeEpoch(initialRoute);
  if (beforeEpoch === undefined)
    return { status: "deferred", reason: "RAM route has no publication time" };
  const claim = await client.readClaim();
  if (claim === null || claim.deleting || claim.poolGuid !== poolGuid)
    return { status: "deferred", reason: "RAM golden claim changed pools" };

  const selected = await client.selectedSnapshot();
  let expectedSnapshot: string | undefined;
  if (preflight !== undefined) {
    expectedSnapshot = nvmeGoldenSnapshot(await client.nvmeSnapshot());
    if (
      expectedSnapshot === undefined ||
      preflight.fingerprint !== `${expectedSnapshot}@${poolGuid}`
    )
      return {
        status: "deferred",
        reason: "NVMe golden snapshot or RAM pool changed before seed",
      };
    const reason = await keepServingReason(
      client,
      preflight,
      selected,
      initialRoute,
    );
    if (reason !== undefined)
      return { status: "deferred", retainedSelection: true, reason };
  }
  if (selected !== undefined && selected !== "")
    await client.clearSelectedSnapshot(selected);
  const routeReason = await awaitFallbackRoute(client, {
    poolGuid,
    beforeEpoch,
    selected,
    wait,
    heartbeat,
  });
  if (routeReason !== undefined)
    return { status: "deferred", reason: routeReason };
  const admissionReason = await verifyAdmissionFallback(
    client,
    expectedSnapshot,
  );
  if (admissionReason !== undefined)
    return { status: "deferred", reason: admissionReason };
  const retired = await retireGoldenSnapshots(client, wait, heartbeat);
  if (retired.status === "deferred") return retired;
  const spaceReason = await awaitReclaimedSpace(
    client,
    poolGuid,
    wait,
    heartbeat,
  );
  return spaceReason === undefined
    ? retired
    : { status: "deferred", reason: spaceReason };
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
  async prepareCiWorkspaceGoldenRamSeed(
    preflight?: GoldenRamSeedPreflight,
  ): Promise<GoldenRamSeedPreparation> {
    const context = Context.current();
    const result = await prepareGoldenRamSeed(
      clusterClient(),
      (ms) => context.sleep(ms),
      (progress) => {
        context.heartbeat(progress);
      },
      preflight,
    );
    log("info", "CI RAM golden seed prepared", result);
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
