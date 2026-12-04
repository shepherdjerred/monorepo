import { DeliveryError } from "#domain/error.ts";
import { WorkerPoolSnapshotSchema } from "#shared/contract.ts";
import type {
  ExecutorIdentity,
  Principal,
  WorkerRetirementClaim,
  TrmnlRepairClaim,
} from "#shared/contract.ts";
import { lock, required, audit } from "#infrastructure/delivery-records.ts";
import type { Delivery } from "#infrastructure/delivery.ts";
import {
  id,
  environment,
  type Transaction,
} from "#infrastructure/delivery-data.ts";
import { materializeWorkerSnapshot } from "#infrastructure/worker-pool/pool.ts";
import { validateWorkerRetirementClaim } from "#infrastructure/worker-pool/retirement.ts";
import { admitPlatformDeployment } from "#infrastructure/platform/lifecycle.ts";
import {
  requireControlPlaneQuiescence,
  admitControlPlaneUpgrade,
} from "#infrastructure/control-plane/lifecycle.ts";
import { claimTrmnlRepair } from "#infrastructure/trmnl-repair/claim.ts";
import { readmitDeployment } from "#infrastructure/execution/readmission.ts";
import { holdPlatformLock } from "#infrastructure/platform/lifecycle.ts";
import {
  admissionDefinition,
  admissionTargets,
  inspectQueuedAdmission,
  recheckAdmission,
} from "#infrastructure/execution/admission.ts";
import { requireDispatchBarrier } from "#infrastructure/execution/dispatch-barrier.ts";
import { requireNoContentBarrier } from "#infrastructure/content-recovery/ownership.ts";
import { releaseTerminalOwnership } from "#infrastructure/terminal-ownership.ts";
import { staleSource } from "#infrastructure/selection/selection.ts";
import {
  expireApproval,
  leaseExpiry,
  observesApplication,
  requireLiveLease,
  requireSameExecutor,
  type DeploymentRow,
} from "#infrastructure/execution/ownership.ts";

function repairClaimProof(
  proof: WorkerRetirementClaim | TrmnlRepairClaim | undefined,
) {
  return proof !== undefined && "sourceWorkflow" in proof ? proof : undefined;
}
function retirementClaimProof(
  proof: WorkerRetirementClaim | TrmnlRepairClaim | undefined,
) {
  if (proof === undefined) return;
  if ("proofs" in proof) return proof;
  throw new DeliveryError(
    "INVALID",
    "Repair proof belongs only to a TRMNL repair deployment",
  );
}
type ClaimInput = {
  deploymentId: string;
  actor: Principal;
  claimProof: WorkerRetirementClaim | TrmnlRepairClaim | undefined;
  executor: ExecutorIdentity | undefined;
  owned: { leaseExpiresAt: Date } & Partial<ExecutorIdentity>;
  concurrency: number;
};

/**
 * A request whose binding generation moved, or whose promotion source no
 * longer holds its set, fails before any effect (E2, H2, M2).
 */
async function rejectStale(
  tx: Transaction,
  input: ClaimInput,
  message = "Deployment inputs are stale; request a new deployment",
) {
  await tx.deployment.update({
    where: { id: input.deploymentId },
    data: { status: "failed", message, finishedAt: new Date() },
  });
  await releaseTerminalOwnership(tx, input.deploymentId);
  await expireApproval(tx, input.deploymentId);
  await tx.outbox.deleteMany({ where: { deploymentId: input.deploymentId } });
  await audit(tx, input.actor, {
    action: "deployment.admission_rejected",
    entityId: input.deploymentId,
    requestId: id(),
  });
  return { status: "rejected", message } as const;
}

async function admitRetirement(
  tx: Transaction,
  row: DeploymentRow,
  input: ClaimInput,
) {
  const retirementProof = retirementClaimProof(input.claimProof);
  if (row.kind !== "retire-host") {
    if (retirementProof !== undefined)
      throw new DeliveryError(
        "INVALID",
        "Retirement proof belongs only to a retirement deployment",
      );
    return;
  }
  const proof = await validateWorkerRetirementClaim(tx, {
    deployment: row,
    proof: retirementProof,
    running: false,
  });
  await audit(tx, input.actor, {
    action: "worker.retirement_proved",
    entityId: row.id,
    requestId: id(),
    metadata: proof,
  });
}

/** Admission of a queued deployment: generation, bound, prerequisites, then every lock. */
async function admitQueued(
  this: Delivery,
  tx: Transaction,
  row: DeploymentRow,
  input: ClaimInput & { afterSelfHosted: Date | undefined },
) {
  const { deploymentId, afterSelfHosted } = input;
  await lock(tx, `environment:${row.environmentId}`);
  const env = await environment(tx, row.environmentId);
  if (env.generation !== row.expectedGeneration) return rejectStale(tx, input);
  // A promote or an eligible deploy still takes its source's current,
  // settled acceptance when it is admitted, not only when requested (M2).
  const stale = await staleSource(tx, row, env);
  if (stale !== null) return rejectStale(tx, input, stale);
  if (env.activeDeploymentId !== null)
    throw new DeliveryError("BUSY", "Environment has an active deployment");
  const running = await tx.deployment.count({
    where: { status: "running", id: { not: deploymentId } },
  });
  if (running >= input.concurrency)
    throw new DeliveryError(
      "BUSY",
      "Executor concurrency bound is reached; the deployment stays queued",
    );
  const definition = await admissionDefinition(tx, row.pipelineRevisionId);
  const { instances, shared } = admissionTargets(definition, env.application);
  const admissionSnapshot = await inspectQueuedAdmission(tx, row, {
    promotionSourceEnvironmentId: env.promotionSourceEnvironmentId,
    definition,
    instances,
  });
  const service = await tx.service.findUniqueOrThrow({
    where: { id: row.serviceId },
    select: { selfHosted: true },
  });
  if (shared)
    await holdPlatformLock(tx, deploymentId, false, {
      selfHosted: service.selfHosted,
    });
  await admitPlatformDeployment(tx, row, this.catalog, { actor: input.actor });
  await admitControlPlaneUpgrade(tx, row, this.catalog);
  await admitRetirement(tx, row, input);
  await tx.targetLock.createMany({
    data: instances.map((instance) => ({ instance, deploymentId })),
    skipDuplicates: true,
  });
  if (
    row.workerSnapshot !== null &&
    row.kind !== "retire-host" &&
    row.kind !== "adopt-worker"
  )
    await materializeWorkerSnapshot(
      tx,
      WorkerPoolSnapshotSchema.parse(row.workerSnapshot),
    );
  // Claim records desire and ownership only; the environment's declared
  // binding and generation change on acceptance alone (model E1, E3).
  await tx.environment.update({
    where: { id: env.id },
    data: {
      activeDeploymentId: deploymentId,
      ...(observesApplication(row)
        ? { desiredVersionSetRevisionId: row.versionSetRevisionId }
        : {}),
    },
  });
  await tx.deployment.update({
    where: { id: deploymentId },
    data: {
      status: "running",
      // Keep the turn consumed even when the API replica's clock is behind
      // the replica that recorded the preceding finish.
      startedAt: new Date(
        Math.max(Date.now(), afterSelfHosted?.getTime() ?? 0),
      ),
      admissionSnapshot,
      ...input.owned,
    },
  });
  await audit(tx, input.actor, {
    action: "deployment.claimed",
    entityId: deploymentId,
    requestId: id(),
    metadata: { instances, ...input.executor },
  });
  return { status: "claimed" } as const;
}

async function admitClaim(this: Delivery, tx: Transaction, input: ClaimInput) {
  const { deploymentId, actor } = input;
  await lock(tx, "delivery:claim");
  await requireNoContentBarrier(tx);
  await lock(tx, `deployment:${deploymentId}`);
  const row = required(
    await tx.deployment.findUnique({ where: { id: deploymentId } }),
    "Deployment",
  );
  await requireControlPlaneQuiescence(tx, row);
  const afterSelfHosted = await requireDispatchBarrier(
    tx,
    row,
    input.concurrency,
  );
  requireSameExecutor(row, input.executor);
  if (row.handoffAt !== null)
    throw new DeliveryError(
      "CONFLICT",
      "A handed-off deployment passes only through its successor's handoff claim (D8)",
    );
  // A lapsed lease is neither resumed nor fenced; the lease scan recovers it.
  requireLiveLease(row);
  // D7: once an executor identity owns the deployment, a claim that names
  // none (a native Job's or an in-flight step's fence) only rechecks
  // admission. Only the recorded executor renews the lease, so an anonymous
  // caller never extends or takes ownership.
  const fence = input.executor === undefined && row.workflowId !== null;
  if (row.kind === "repair-trmnl") {
    await claimTrmnlRepair(tx, row, repairClaimProof(input.claimProof), actor);
    if (!fence)
      await tx.deployment.update({
        where: { id: deploymentId },
        data: input.owned,
      });
    return { status: "claimed" } as const;
  }
  if (row.status === "running") {
    // The same workflow resumes after a transient failure (D7).
    await readmitDeployment.call(this, tx, row, {
      actor,
      retirementProof: retirementClaimProof(input.claimProof),
    });
    await recheckAdmission(tx, row);
    if (fence) return { status: "claimed" } as const;
    await tx.deployment.update({
      where: { id: deploymentId },
      data: input.owned,
    });
    return { status: "claimed" } as const;
  }
  if (row.status !== "queued")
    throw new DeliveryError("CONFLICT", "Deployment is not queued");
  return admitQueued.call(this, tx, row, { ...input, afterSelfHosted });
}

/**
 * Takes ownership of a deployment for one executor identity under a lease
 * (D7), within the global concurrency bound (D10).
 */
export async function claim(
  this: Delivery,
  ...args: [
    deploymentId: string,
    actor: Principal,
    claimProof?: WorkerRetirementClaim | TrmnlRepairClaim,
    executor?: ExecutorIdentity,
  ]
) {
  const [deploymentId, actor, claimProof, executor] = args;
  const [leaseSeconds, concurrency] = await Promise.all([
    this.policy.leaseSeconds(),
    this.policy.executorConcurrency(),
  ]);
  const input: ClaimInput = {
    deploymentId,
    actor,
    claimProof,
    executor,
    owned: { leaseExpiresAt: leaseExpiry(leaseSeconds), ...executor },
    concurrency,
  };
  const admission = await this.database.$transaction((tx) =>
    admitClaim.call(this, tx, input),
  );
  if (admission.status === "rejected")
    throw new DeliveryError("CONFLICT", admission.message);
  return this.detail(deploymentId);
}
