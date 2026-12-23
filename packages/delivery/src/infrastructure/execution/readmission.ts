import type { Deployment } from "#generated/prisma/client.ts";
import type { AnyWorkerRetirementClaim, Principal } from "#shared/contract.ts";
import type { DeliveryContext } from "#infrastructure/delivery-context.ts";
import { id, type Transaction } from "#infrastructure/delivery-data.ts";
import { audit, lock } from "#infrastructure/delivery-records.ts";
import { admitControlPlaneUpgrade } from "#infrastructure/control-plane/lifecycle.ts";
import { readmitPlatformDeployment } from "#infrastructure/platform/lifecycle.ts";
import { validateWorkerRetirementClaim } from "#infrastructure/worker-pool/retirement.ts";

/** Recheck existing ownership and fresh external prerequisites before effects. */
export async function readmitDeployment(
  this: DeliveryContext,
  tx: Transaction,
  row: Deployment,
  input: {
    actor: Principal;
    retirementProof: AnyWorkerRetirementClaim | undefined;
  },
) {
  await admitControlPlaneUpgrade(tx, row, this.catalog);
  await readmitPlatformDeployment(tx, row, this.catalog, input.actor);
  if (row.kind === "retire-host") {
    await lock(tx, `environment:${row.environmentId}`);
    const proof = await validateWorkerRetirementClaim(tx, {
      deployment: row,
      proof: input.retirementProof,
      running: true,
    });
    await audit(tx, input.actor, {
      action: "worker.retirement_proved",
      entityId: row.id,
      requestId: id(),
      metadata: proof,
    });
  }
}
