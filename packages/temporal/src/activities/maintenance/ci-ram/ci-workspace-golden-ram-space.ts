import { CI_RAM_WORKSPACE_VOLUME_BYTES } from "#activities/maintenance/ci-workspace-golden.ts";
import {
  livePoolGuid,
  type WorkspaceRoute,
} from "#shared/ci-ram/ci-workspace-route.ts";

type ReclaimClient = {
  route: () => Promise<WorkspaceRoute>;
  readClaim: () => Promise<{
    poolGuid: string | undefined;
    deleting: boolean;
  } | null>;
};

export const DELETE_POLL_MS = 5000;
export const ROUTE_POLL_ATTEMPTS = 12;
const SEED_MIN_FREE_BYTES = CI_RAM_WORKSPACE_VOLUME_BYTES + 2 * 1024 ** 3;

export function routeEpoch(route: WorkspaceRoute): number | undefined {
  const epoch = Number(route.publishedAt);
  return Number.isSafeInteger(epoch) && epoch > 0 ? epoch : undefined;
}

function routeFreeBytes(route: WorkspaceRoute): number | undefined {
  const free = Number(route.freeBytes);
  return Number.isSafeInteger(free) && free >= 0 ? free : undefined;
}

/** Require a fresh ZFS reading after VolumeSnapshot deletion releases blocks. */
export async function awaitReclaimedSpace(
  client: ReclaimClient,
  poolGuid: string,
  wait: (ms: number) => Promise<void>,
  heartbeat: (progress: Record<string, unknown>) => void,
): Promise<string | undefined> {
  const beforeDeleteRoute = await client.route();
  const beforeDeleteEpoch = routeEpoch(beforeDeleteRoute);
  if (beforeDeleteEpoch === undefined)
    return "RAM route has no publication time";
  for (let attempt = 0; attempt < ROUTE_POLL_ATTEMPTS; attempt++) {
    const route = await client.route();
    if (route.poolGuid !== poolGuid || livePoolGuid(route) === undefined)
      return "RAM pool changed after snapshot deletion";
    if (
      route.state === "seeding" &&
      (routeEpoch(route) ?? 0) > beforeDeleteEpoch &&
      (routeFreeBytes(route) ?? 0) >= SEED_MIN_FREE_BYTES
    ) {
      const claimAfter = await client.readClaim();
      if (claimAfter?.poolGuid !== poolGuid || claimAfter.deleting)
        return "RAM golden claim changed after snapshot deletion";
      return undefined;
    }
    heartbeat({
      freeBytes: route.freeBytes,
      awaitingPoolSpace: SEED_MIN_FREE_BYTES,
    });
    await wait(DELETE_POLL_MS);
  }
  return "RAM pool has not reclaimed space for the seed";
}
