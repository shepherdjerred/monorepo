import { Context } from "@temporalio/activity";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import { connectInClusterTemporal } from "#lib/delivery/temporal-connection.ts";
import { KubeConfig } from "@kubernetes/client-node";
import { z } from "zod";
import {
  WorkerRecoveryContextSchema,
  WorkerRecoveryObservationSchema,
} from "@shepherdjerred/delivery/contract";
import { deliveryRequest } from "#lib/delivery/client.ts";
import { proveSettledWorkerRecovery } from "#lib/delivery/workers/worker-recovery.ts";
import { workerRecoveryEffects } from "#lib/delivery/workers/worker-recovery-effects.ts";

export async function inspectDeliveryWorkerRecovery(id: string): Promise<void> {
  await withActivityHeartbeat(
    Context.current(),
    async () => {
      const path = `worker-recovery/${encodeURIComponent(id)}`;
      const context = await deliveryRequest(path, WorkerRecoveryContextSchema);
      if (context.intent.status !== "pending") return;
      const connection = await connectInClusterTemporal();
      const kubernetes = new KubeConfig();
      kubernetes.loadFromCluster();
      try {
        const proof = await connection.withDeadline(
          Date.now() + 20 * 60_000,
          async () =>
            await proveSettledWorkerRecovery(
              context,
              workerRecoveryEffects({
                connection,
                kubernetes,
                // The API reads the target with its own identity (D5, I2).
                observe: async () =>
                  await deliveryRequest(
                    `${path}/observation`,
                    WorkerRecoveryObservationSchema,
                  ),
              }),
            ),
        );
        await deliveryRequest(`${path}/complete`, z.unknown(), proof);
      } finally {
        await connection.close();
      }
    },
    { stage: "inspect-worker-recovery" },
  );
}

export async function failDeliveryWorkerRecovery(id: string): Promise<void> {
  await deliveryRequest(
    `worker-recovery/${encodeURIComponent(id)}/fail`,
    z.unknown(),
    {
      message:
        "Independent worker recovery proof failed; failed release and its ownership remain unchanged. Inspect exact Workflow/Job/native operation receipts.",
    },
  );
}
