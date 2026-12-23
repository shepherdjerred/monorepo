import { connectInClusterTemporal } from "#lib/delivery/temporal-connection.ts";
import {
  retiringWorkerIdsOf,
  type DeploymentDetail,
} from "@shepherdjerred/delivery/contract";
import {
  proveWorkerRetirement,
  retirementEffects,
} from "#lib/delivery/workers/worker-retirement.ts";
import { deliveryWorkerPool } from "#lib/delivery/workers/worker-pool.ts";

/**
 * Fresh drainage and routing proofs for every host a retirement scales to
 * zero, as one batch claim. Each host gets its own deadline so a batch is
 * bounded per host rather than by the size of the set.
 */
export async function workerRetirementClaim(detail: DeploymentDetail) {
  const pool = deliveryWorkerPool(detail);
  if (pool?.workerOperation !== "retire") return {};
  const retiringIds = retiringWorkerIdsOf(pool);
  if (retiringIds.length === 0)
    throw new Error("Missing retirement worker identity");
  const connection = await connectInClusterTemporal();
  try {
    const effects = retirementEffects(connection);
    const workers = [];
    for (const workerId of retiringIds) {
      const claim = await connection.withDeadline(
        Date.now() + 45_000,
        async () => await proveWorkerRetirement(pool, workerId, effects),
      );
      workers.push({ workerId, proofs: claim.proofs });
    }
    return { workers };
  } finally {
    await connection.close();
  }
}
