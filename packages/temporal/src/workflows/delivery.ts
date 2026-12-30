import {
  CancellationScope,
  continueAsNew,
  deprecatePatch,
  isCancellation,
  patched,
  proxyActivities,
  sleep,
} from "@temporalio/workflow";
import type { DeliveryActivities } from "#activities/delivery/index.ts";
import type { PlatformDeliveryActivities } from "#activities/delivery/platform/index.ts";
import type { DeliveryModelStepResult } from "#shared/delivery-executor.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  DELIVERY_WAIT_ROLLOVER_PATCH,
  admissionRolloverDue,
} from "./delivery/admission.ts";
import { runStepAcrossReplacements } from "./delivery/executor-replacement.ts";
import { retryTransientStep } from "./delivery/step-retry.ts";
import { reapSettledJobs } from "./delivery/job-reaper.ts";
import { proposeDrainedRetirements } from "./delivery/retirement.ts";
import { inspectWorkerRecovery } from "./delivery/worker-recovery.ts";

const metadata = proxyActivities<DeliveryActivities>({
  taskQueue: TASK_QUEUES.DELIVERY,
  startToCloseTimeout: "2 minutes",
  retry: {
    maximumAttempts: 5,
    initialInterval: "5 seconds",
    maximumInterval: "30 seconds",
  },
});
const mutation = proxyActivities<DeliveryActivities>({
  taskQueue: TASK_QUEUES.DELIVERY,
  startToCloseTimeout: "25 minutes",
  // The single Temporal server can briefly restart during an owned release.
  // Keep heartbeats/cancellation active without expiring effects during that gap.
  heartbeatTimeout: "5 minutes",
  // A worker crash or lost subprocess receipt requires inspection, not a repeat write.
  retry: { maximumAttempts: 1 },
});
const observation = proxyActivities<DeliveryActivities>({
  taskQueue: TASK_QUEUES.DELIVERY,
  startToCloseTimeout: "25 minutes",
  heartbeatTimeout: "5 minutes",
  retry: {
    maximumAttempts: 3,
    initialInterval: "10 seconds",
    maximumInterval: "30 seconds",
  },
});
const housekeepingObservation = proxyActivities<DeliveryActivities>({
  taskQueue: TASK_QUEUES.DELIVERY,
  startToCloseTimeout: "3 minutes",
  retry: {
    maximumAttempts: 2,
    initialInterval: "10 seconds",
    maximumInterval: "30 seconds",
  },
});
const jobs = proxyActivities<DeliveryActivities>({
  taskQueue: TASK_QUEUES.DELIVERY,
  startToCloseTimeout: "135 minutes",
  heartbeatTimeout: "5 minutes",
  retry: { maximumAttempts: 1 },
});
const qualification = proxyActivities<DeliveryActivities>({
  taskQueue: TASK_QUEUES.DELIVERY,
  startToCloseTimeout: "3 minutes",
  retry: { initialInterval: "5s", maximumInterval: "20s", maximumAttempts: 2 },
});
const platform = proxyActivities<PlatformDeliveryActivities>({
  taskQueue: TASK_QUEUES.DELIVERY_PLATFORM,
  startToCloseTimeout: "135 minutes",
  heartbeatTimeout: "5 minutes",
  retry: { maximumAttempts: 1 },
});
const controlPlane = proxyActivities<PlatformDeliveryActivities>({
  taskQueue: TASK_QUEUES.DELIVERY_PLATFORM,
  startToCloseTimeout: "135 minutes",
  scheduleToCloseTimeout: "150 minutes",
  heartbeatTimeout: "5 minutes",
  // Continuations inspect the same persisted native Job UID; they never repeat a missing Job.
  retry: {
    maximumAttempts: 10,
    initialInterval: "5 seconds",
    maximumInterval: "30 seconds",
  },
});
/** Replay-only TRMNL activity scheduled by pre-retirement TRMNL histories. */
type RetiredTrmnlActivities = {
  applyDeliveryTrmnlPlugins: (
    deploymentId: string,
  ) => Promise<Awaited<ReturnType<DeliveryActivities["verifyDelivery"]>>>;
};
const retiredMutation = proxyActivities<RetiredTrmnlActivities>({
  taskQueue: TASK_QUEUES.DELIVERY,
  startToCloseTimeout: "25 minutes",
  heartbeatTimeout: "5 minutes",
  retry: { maximumAttempts: 1 },
});

type Ready = Extract<
  Awaited<ReturnType<DeliveryActivities["prepareDelivery"]>>,
  { status: "ready" }
> & {
  /** Replay-only flags recorded by pre-retirement histories. */
  readonly minecraftUpgrade?: boolean;
  readonly trmnlRepair?: boolean;
  readonly trmnlPlugins?: boolean;
};

/** Control-plane, platform, and replay-only retired TRMNL repair releases run one Activity each. */
async function specializedRelease(deploymentId: string, ready: Ready) {
  if (ready.trmnlRepair === true)
    return await retiredMutation.applyDeliveryTrmnlPlugins(deploymentId);
  if (ready.controlPlane)
    return await controlPlane.executeDeliveryControlPlane(deploymentId);
  return ready.platform
    ? await platform.executeDeliveryPlatform(deploymentId)
    : null;
}

async function executeStandardDeployment(
  deploymentId: string,
  readyState: Ready,
): Promise<void> {
  if (readyState.workerHosts)
    await jobs.inspectDeliveryWorkerImages(deploymentId);
  if (readyState.minecraftUpgrade === true)
    deprecatePatch("drop-minecraft-preservation-v1");
  await mutation.applyDelivery(deploymentId);
  if (readyState.workerRollout) {
    const plan = await jobs.prepareDeliveryWorker(deploymentId);
    await jobs.stepDeliveryWorker(deploymentId, plan, "promote");
    await jobs.stepDeliveryWorker(deploymentId, plan, "verify");
  }
  const evidence = await observation.verifyDelivery(deploymentId);
  if (readyState.scoutSite)
    evidence.push(...(await mutation.applyDeliveryScoutSite(deploymentId)));
  if (readyState.trmnlPlugins === true)
    evidence.push(
      ...(await retiredMutation.applyDeliveryTrmnlPlugins(deploymentId)),
    );
  await metadata.finishDelivery(deploymentId, {
    status: "succeeded",
    evidence,
  });
}

export async function deliveryDeploymentWorkflow(input: {
  deploymentId: string;
}): Promise<void> {
  let claimed = false;
  try {
    deprecatePatch(DELIVERY_WAIT_ROLLOVER_PATCH);
    let ready = await metadata.prepareDelivery(input.deploymentId);
    for (let waits = 0; ready.status === "waiting"; waits++) {
      if (admissionRolloverDue(waits))
        await continueAsNew<typeof deliveryDeploymentWorkflow>(input);
      await sleep("30 seconds");
      ready = await metadata.prepareDelivery(input.deploymentId);
    }
    if (ready.status === "terminal") return;
    const readyState: Ready = ready;
    claimed = true;
    // Deployments of model recipes run the step executor (T3).
    if (readyState.model) {
      deprecatePatch("delivery-model-executor-v1");
      const outcome = await runModelRecipe(input.deploymentId);
      // The result is recorded, or the successor owns it now (D8); nothing
      // after this may rewrite it.
      claimed = false;
      await settleModelAcceptance(input.deploymentId, outcome);
      return;
    }
    const specialized = await specializedRelease(
      input.deploymentId,
      readyState,
    );
    if (specialized !== null) {
      await metadata.finishDelivery(input.deploymentId, {
        status: "succeeded",
        evidence: specialized,
      });
      return;
    }
    await executeStandardDeployment(input.deploymentId, readyState);
  } catch (error) {
    if (!claimed) throw error;
    await CancellationScope.nonCancellable(async () => {
      await metadata.finishDelivery(input.deploymentId, {
        status: isCancellation(error) ? "canceled" : "failed",
        evidence: [],
      });
    });
    throw error;
  }
}

/**
 * The step iterator (T3): each frozen step from the first unsettled one,
 * renewing the lease first; every step records its intent before its effect.
 */
async function runModelRecipe(
  deploymentId: string,
): Promise<"accepted" | "handed-off"> {
  const plan = await metadata.planDeliveryModel(deploymentId);
  // Tofu steps hold platform authority and run on the platform queue.
  const runOnce = async (key: string): Promise<DeliveryModelStepResult> =>
    plan.platform.includes(key)
      ? await platform.runDeliveryModelPlatformStep(deploymentId, key)
      : await jobs.runDeliveryModelStep(deploymentId, key);
  // Histories planned before retries list no retryable step.
  const retryable = new Set(plan.retryable);
  const attempt = async (key: string): Promise<DeliveryModelStepResult> =>
    await runStepAcrossReplacements({
      deploymentId,
      key,
      handoff: plan.handoff,
      runOnce,
      renewLease: metadata.renewDeliveryLease,
    });
  const run = async (key: string): Promise<DeliveryModelStepResult> =>
    retryable.has(key)
      ? await retryTransientStep(
          () => attempt(key),
          () => metadata.renewDeliveryLease(deploymentId),
        )
      : await attempt(key);
  for (const key of plan.keys.slice(plan.resumeAt)) {
    await metadata.renewDeliveryLease(deploymentId);
    let step = await run(key);
    // Operator-run and approve steps wait for a person outside the executor.
    while (step.waiting) {
      await sleep("1 minute");
      await metadata.renewDeliveryLease(deploymentId);
      step = await run(key);
    }
  }
  // D8: the applied change may replace this executor; leave the deployment
  // owned with a frozen lease for the successor, which verifies acceptance.
  if (plan.handoff) {
    deprecatePatch("delivery-self-hosted-handoff-v1");
    await metadata.handOffDelivery(deploymentId);
    return "handed-off";
  }
  const evidence = await observation.acceptDeliveryModel(deploymentId);
  await metadata.finishDelivery(deploymentId, {
    status: "succeeded",
    evidence,
  });
  return "accepted";
}

/**
 * D8: the successor executor of a handed-off self-hosted deployment. It
 * claims the handoff marker before anything else, then verifies acceptance
 * from the frozen record and finishes it. If it cannot, the deployment ends
 * recovery-required with its locks and the dispatch barrier held.
 */
export async function deliveryHandoffWorkflow(input: {
  deploymentId: string;
}): Promise<void> {
  await metadata.claimDeliveryHandoff(input.deploymentId);
  try {
    const evidence = await observation.acceptDeliveryModel(input.deploymentId);
    await metadata.finishDelivery(input.deploymentId, {
      status: "succeeded",
      evidence,
    });
  } catch (error) {
    await CancellationScope.nonCancellable(async () => {
      await metadata.failDeliveryHandoff(input.deploymentId);
    });
    throw error;
  }
  await settleModelAcceptance(input.deploymentId, "accepted");
}

/** After acceptance: self-heal on the accepted source (T4). */
async function settleModelAcceptance(
  deploymentId: string,
  outcome: "accepted" | "handed-off",
) {
  // A handed-off deployment is settled by its successor (D8).
  if (outcome === "handed-off") return;
  await metadata.settleDeliveryModel(deploymentId);
}

/** Every observation runs independently; failures surface after all complete. */
async function observeAcceptedSelections(
  proxy: Pick<
    DeliveryActivities,
    "observeDeliveryMonitors" | "observeDeliveryDrift" | "removeDeliveryTargets"
  >,
): Promise<unknown[]> {
  const outcomes = await Promise.allSettled([
    proxy.observeDeliveryMonitors(),
    proxy.observeDeliveryDrift(),
    proxy.removeDeliveryTargets(),
  ]);
  const failures: unknown[] = [];
  for (const outcome of outcomes)
    if (outcome.status === "rejected") failures.push(outcome.reason);
  return failures;
}

/**
 * Periodic Delivery housekeeping: monitors, self-heal drift, removed targets,
 * drained-host retirement proposals, and settled-Job reaping. Runs on its own
 * schedule so slow observations or reaping cannot block critical dispatch.
 */
export async function deliveryHousekeepingWorkflow(): Promise<void> {
  const failures = [
    ...(await observeAcceptedSelections(housekeepingObservation)),
    ...(await proposeDrainedRetirements()),
    ...(await reapSettledJobs()),
  ];
  if (failures.length > 0) throw failures[0];
}

export async function deliveryDispatchWorkflow() {
  deprecatePatch("drop-delivery-replication-v1");
  deprecatePatch("drop-minecraft-recovery-dispatch-v1");
  const [
    qualified,
    dispatched,
    recovered,
    forumQualified,
    forumBaseline,
    platformRecovered,
  ] = await Promise.allSettled([
    qualification.qualifyDeliveryBuilds(),
    metadata.dispatchPendingDeliveries(),
    metadata.dispatchDeliveryWorkerRecoveries(),
    qualification.qualifyDeliveryForumBundles(),
    metadata.dispatchDeliveryForumBaselines(),
    metadata.dispatchDeliveryPlatformRecoveries(),
  ]);
  const referenceResults =
    patched("delivery-qualified-reference-reconciliation-v1") &&
    qualified.status === "fulfilled"
      ? await Promise.allSettled([qualification.reconcileQualifiedReferences()])
      : [];
  // Pre-split dispatch ticks ran housekeeping inline; new ticks delegate it to
  // deliveryHousekeepingWorkflow on its own schedule.
  deprecatePatch("delivery-dispatch-model-v1");
  const tickFailures = patched("split-delivery-housekeeping-v1")
    ? []
    : [
        ...(await observeAcceptedSelections(observation)),
        ...(await proposeDrainedRetirements()),
        ...(await reapSettledJobs()),
      ];
  for (const result of [
    dispatched,
    qualified,
    recovered,
    forumQualified,
    forumBaseline,
    platformRecovered,
  ])
    if (result.status === "rejected") throw result.reason;
  for (const result of referenceResults)
    if (result.status === "rejected") throw result.reason;
  if (tickFailures.length > 0) throw tickFailures[0];
  if (dispatched.status === "fulfilled") return dispatched.value;
  throw dispatched.reason;
}

export async function deliveryPlatformRecoveryWorkflow(input: {
  intentId: string;
}): Promise<void> {
  try {
    await platform.inspectDeliveryPlatformRecovery(input.intentId);
  } catch (error) {
    await CancellationScope.nonCancellable(async () => {
      await metadata.failDeliveryPlatformRecovery(input.intentId);
    });
    throw error;
  }
}

export async function deliveryWorkerRecoveryWorkflow(input: {
  intentId: string;
}): Promise<void> {
  await inspectWorkerRecovery(input.intentId);
}

export async function deliveryForumBaselineWorkflow(input: {
  intentId: string;
}): Promise<void> {
  try {
    await observation.observeDeliveryForumBaseline(input.intentId);
  } catch (error) {
    await CancellationScope.nonCancellable(async () => {
      await metadata.failDeliveryForumBaseline(input.intentId);
    });
    throw error;
  }
}
