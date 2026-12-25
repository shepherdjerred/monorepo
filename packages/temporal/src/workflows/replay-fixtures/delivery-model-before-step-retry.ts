// Frozen model executor recorded before transient step retries: one attempt
// per step, then the deployment finishes failed.
import { proxyActivities } from "@temporalio/workflow";

// Only the commands a failed step records; a replay compares activity types.
type FailedStepActivities = {
  prepareDelivery: (id: string) => Promise<unknown>;
  planDeliveryModel: (id: string) => Promise<{ keys: string[] }>;
  renewDeliveryLease: (id: string) => Promise<void>;
  runDeliveryModelStep: (id: string, key: string) => Promise<unknown>;
  finishDelivery: (
    id: string,
    result: { status: "failed"; evidence: [] },
  ) => Promise<void>;
};

const delivery = proxyActivities<FailedStepActivities>({
  taskQueue: "delivery",
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 1 },
});

export async function deliveryDeploymentWorkflow(input: {
  deploymentId: string;
}) {
  const { deploymentId } = input;
  await delivery.prepareDelivery(deploymentId);
  const plan = await delivery.planDeliveryModel(deploymentId);
  try {
    for (const key of plan.keys) {
      await delivery.renewDeliveryLease(deploymentId);
      await delivery.runDeliveryModelStep(deploymentId, key);
    }
  } catch (error) {
    await delivery.finishDelivery(deploymentId, {
      status: "failed",
      evidence: [],
    });
    throw error;
  }
}
