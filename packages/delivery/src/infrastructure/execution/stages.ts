import { DeliveryError } from "#domain/error.ts";
import { DeploymentSchema, PipelineRevisionSchema } from "#shared/contract.ts";
import { minecraftUpgradeOf } from "#shared/model/recipe-view.ts";
import {
  PLAN_APPROVAL_STAGE_KEY,
  attestationStageKey,
  stepStageKey,
} from "#shared/model/stage-keys.ts";
import type {
  FinishDeployment,
  Principal,
  StageInput,
  StageRequest,
} from "#shared/contract.ts";
import {
  fingerprint,
  wire,
  lock,
  required,
  audit,
  validateFinish,
} from "#infrastructure/delivery-records.ts";
import type { DeliveryContext } from "#infrastructure/delivery-context.ts";
import {
  terminal,
  id,
  environment,
  evidence,
  type Transaction,
} from "#infrastructure/delivery-data.ts";
import { acceptWorkerRetirement } from "#infrastructure/worker-pool/retirement.ts";
import { acceptWorkerBaseline } from "#infrastructure/worker-pool/baseline.ts";
import { validateSpecializedSuccess } from "#infrastructure/specialized-success.ts";
import {
  holdPlatformLock,
  validatePlatformSuccess,
} from "#infrastructure/platform/lifecycle.ts";
import { requireNoContentBarrier } from "#infrastructure/content-recovery/ownership.ts";
import {
  admitExternalConditionExit,
  defersPlatformLockToApply,
  leavesExternalCondition,
  requireNoSelfHostedBarrierHolder,
} from "#infrastructure/execution/admission.ts";
import { validateControlPlaneSuccess } from "#infrastructure/control-plane/lifecycle.ts";
import { recomposeTracking } from "#infrastructure/composition/automatic.ts";
import { acceptanceMonitor } from "#infrastructure/monitor/monitor.ts";
import { releaseTerminalOwnership } from "#infrastructure/terminal-ownership.ts";
import {
  advancesAcceptance,
  type DeploymentRow,
  leaseExpiry,
  observesApplication,
  requireFinishingExecutor,
  requireLiveLease,
  runningDeployment,
  stageWriter,
} from "#infrastructure/execution/ownership.ts";
import {
  FINISH_EVIDENCE_PREFIX,
  stageEvidencePrefix,
} from "#shared/evidence/scope.ts";

/**
 * Stages only a decision records (4.13, H6): an approve step waits on the
 * one human decision of the saved plan. The executor's stage writes refuse
 * them, so an execute credential never records the success a gate trusts.
 */
const DECISION_STAGE_KEYS: ReadonlySet<string> = new Set([
  PLAN_APPROVAL_STAGE_KEY,
]);

/**
 * Stage keys only an operator attestation records (X13): `attestStage`, from
 * the distinct attestor identity, settles them, so an executor cannot
 * approve its own operator-run work.
 */
const ATTESTATION_STAGE_PREFIX = attestationStageKey("");
const APPLY_STEP_KEY = stepStageKey("step", "apply");

function refuseReservedStage(key: string) {
  if (DECISION_STAGE_KEYS.has(key))
    throw new DeliveryError(
      "FORBIDDEN",
      `Stage ${key} is recorded only by its decision, never by an executor`,
    );
  if (key.startsWith(ATTESTATION_STAGE_PREFIX))
    throw new DeliveryError(
      "FORBIDDEN",
      "Only an operator attestation records an attestation stage",
    );
}

/** Stage writes that admission arbitrates under `delivery:claim` (AI-907, D8). */
function admitsUnderClaim(input: { key: string; status: string }) {
  return input.key === APPLY_STEP_KEY || leavesExternalCondition(input);
}

async function acquireDeferredApplyLock(
  tx: Transaction,
  row: { id: string; pipelineRevisionId: string },
  existing: { status: string } | null,
  input: { key: string; status: string },
) {
  if (
    input.key !== APPLY_STEP_KEY ||
    (input.status !== "running" && input.status !== "succeeded")
  )
    return;
  const pipeline = PipelineRevisionSchema.parse(
    wire(
      required(
        await tx.pipeline.findUnique({ where: { id: row.pipelineRevisionId } }),
        "Pipeline",
      ),
    ),
  );
  if (!defersPlatformLockToApply(pipeline.definition)) return;
  if (input.status === "running") {
    await requireNoContentBarrier(tx);
    await requireNoSelfHostedBarrierHolder(tx, row.id);
  }
  await holdPlatformLock(tx, row.id, existing !== null);
}

export async function stage(
  this: DeliveryContext,
  deploymentId: string,
  request: StageRequest,
  actor: Principal,
) {
  // The executor identity proves ownership; the stage is what is recorded.
  const { executor, ...input } = request;
  refuseReservedStage(input.key);
  const leaseSeconds = await this.policy.leaseSeconds();
  return this.database.$transaction(async (tx) => {
    if (admitsUnderClaim(input)) await lock(tx, "delivery:claim");
    const row = await runningDeployment(
      tx,
      deploymentId,
      "Deployment must own the target before recording stages",
    );
    const existing = await tx.stage.findUnique({
      where: { deploymentId_key: { deploymentId, key: input.key } },
    });
    const writer = stageWriter(row, executor, { existing, ...input });
    return recordStageIn(tx, deploymentId, input, {
      actor,
      leaseSeconds: writer === "owner" ? leaseSeconds : null,
    });
  });
}

/**
 * Records one stage of a running deployment inside the caller's
 * transaction, so a decision and the stage it settles commit together.
 * `leaseSeconds` is null when the writer is not the owning executor: such a
 * write proves nothing about the executor's liveness and never renews its
 * lease (D7).
 */
export async function recordStageIn(
  tx: Transaction,
  deploymentId: string,
  input: StageInput,
  { actor, leaseSeconds }: { actor: Principal; leaseSeconds: number | null },
) {
  if (admitsUnderClaim(input)) await lock(tx, "delivery:claim");
  const row = await runningDeployment(
    tx,
    deploymentId,
    "Deployment must own the target before recording stages",
  );
  const existing = await tx.stage.findUnique({
    where: { deploymentId_key: { deploymentId, key: input.key } },
  });
  if (existing === null && row.cancelRequested && input.status === "running")
    throw new DeliveryError(
      "CONFLICT",
      "Cancellation was requested before this external mutation boundary",
    );
  if (existing !== null && existing.operationId !== input.operationId)
    throw new DeliveryError(
      "CONFLICT",
      "Stage operation identity cannot change",
    );
  if (
    existing !== null &&
    existing.status !== "running" &&
    (existing.status !== input.status || existing.message !== input.message)
  )
    throw new DeliveryError("CONFLICT", "Completed stage cannot be rewritten");
  await acquireDeferredApplyLock(tx, row, existing, input);
  await admitExternalConditionExit(tx, row, existing, input);
  const { evidence: items, ...data } = input;
  // A preservation attempt's evidence is append-only for a Minecraft
  // upgrade, whether a v1 pipeline or a model recipe's verified-restore
  // step runs the preservation controller.
  const append =
    /^minecraft-preservation-[1-9]\d*$/u.test(input.key) &&
    minecraftUpgradeOf(
      PipelineRevisionSchema.parse(
        wire(
          required(
            await tx.pipeline.findUnique({
              where: { id: row.pipelineRevisionId },
            }),
            "Pipeline",
          ),
        ),
      ).definition,
    ) !== undefined;
  const updated = await tx.stage.upsert({
    where: { deploymentId_key: { deploymentId, key: input.key } },
    create: { id: id(), deploymentId, startedAt: new Date(), ...data },
    update: data,
  });
  await evidence(
    tx,
    deploymentId,
    items,
    append ||
      (row.kind === "upgrade-control-plane" && input.key === "control-plane")
      ? { prefix: stageEvidencePrefix(input.key), appendOnly: true }
      : stageEvidencePrefix(input.key),
  );
  // The owning executor's stage proves it is alive: it renews the lease.
  if (leaseSeconds !== null)
    await tx.deployment.update({
      where: { id: deploymentId },
      data: { leaseExpiresAt: leaseExpiry(leaseSeconds) },
    });
  await audit(tx, actor, {
    action: "deployment.stage",
    entityId: deploymentId,
    requestId: input.operationId,
    metadata: { stage: input.key, status: input.status },
  });
  return wire(updated);
}

/** Kind-specific acceptance proof and side records of a successful result. */
async function validateSuccess(
  tx: Transaction,
  row: DeploymentRow,
  input: FinishDeployment,
) {
  if (input.status !== "succeeded") return;
  await validatePlatformSuccess(tx, row, input);
  await validateControlPlaneSuccess(tx, row);
  await validateSpecializedSuccess(tx, row);
  await acceptWorkerRetirement(tx, row);
  await acceptWorkerBaseline(tx, row);
}

/** The environment after a result: ownership, observation, and on acceptance the pointer. */
function settledEnvironment(
  row: DeploymentRow,
  input: FinishDeployment,
  options: { accepted: boolean; suppressed: number | null; now: Date },
) {
  const { accepted, suppressed, now } = options;
  return {
    activeDeploymentId: input.recoveryRequired ? row.id : null,
    ...(input.observedRevisionId === undefined
      ? {}
      : {
          observedVersionSetRevisionId: input.observedRevisionId,
          observedAt: now,
        }),
    // Only acceptance moves the accepted selection and the binding
    // generation (model E1, E4, V1).
    ...(accepted
      ? {
          acceptedDeploymentId: row.id,
          generation: { increment: 1 },
          ...(observesApplication(row)
            ? { acceptedVersionSetRevisionId: row.versionSetRevisionId }
            : {}),
        }
      : {}),
    ...(suppressed === null
      ? {}
      : { automaticSuppressedThroughRevision: suppressed }),
  };
}

function requireFinishable(row: DeploymentRow, input: FinishDeployment) {
  if (row.status !== "running")
    throw new DeliveryError("CONFLICT", "Only running deployments can finish");
  validateFinish(input, row.versionSetRevisionId, !observesApplication(row));
}

export async function finish(
  this: DeliveryContext,
  deploymentId: string,
  request: FinishDeployment,
  actor: Principal,
) {
  // The executor identity proves ownership; the result is what is recorded.
  const { executor, ...input } = request;
  return this.database.$transaction(async (tx) => {
    await lock(tx, "delivery:claim");
    await lock(tx, `deployment:${deploymentId}`);
    const row = required(
      await tx.deployment.findUnique({ where: { id: deploymentId } }),
      "Deployment",
    );
    if (terminal.has(row.status)) {
      if (
        row.status !== input.status ||
        row.message !== input.message ||
        row.resultFingerprint !== fingerprint(input)
      )
        throw new DeliveryError("CONFLICT", "Deployment result is immutable");
      return DeploymentSchema.parse(wire(row));
    }
    // D7: a lapsed lease is no longer provably owned, so it reports nothing.
    requireLiveLease(row);
    requireFinishingExecutor(row, executor);
    requireFinishable(row, input);
    const env = await environment(tx, row.environmentId);
    if (env.activeDeploymentId !== deploymentId)
      throw new DeliveryError(
        "CONFLICT",
        "Deployment no longer owns the environment",
      );
    await validateSuccess(tx, row, input);
    await evidence(tx, deploymentId, input.evidence, FINISH_EVIDENCE_PREFIX);
    const accepted =
      input.status === "succeeded" && advancesAcceptance(row.kind);
    const now = new Date();
    const updated = await tx.deployment.update({
      where: { id: deploymentId },
      data: {
        status: input.status,
        message: input.message,
        recoveryRequired: input.recoveryRequired,
        resultFingerprint: fingerprint(input),
        finishedAt: now,
        // Acceptance starts the monitor; without a declared monitor the
        // selection settles on acceptance and is recorded as unmonitored (W1).
        // A host retirement keeps the watch it follows.
        ...(accepted
          ? await acceptanceMonitor(tx, row, env.acceptedDeploymentId, now)
          : {}),
      },
    });
    const suppressed = await manualSelectionBaseline(
      tx,
      row,
      input.status,
      env.automaticSuppressedThroughRevision,
    );
    await tx.environment.update({
      where: { id: env.id },
      data: settledEnvironment(row, input, { accepted, suppressed, now }),
    });
    // Services tracking a component from this environment recompose in the
    // accepting transaction (R7).
    if (accepted && observesApplication(row)) await recomposeTracking(tx, row);
    // A stopped deployment never takes its pending decision, such as a plan
    // approval whose saved plan expired undecided: the approval expires. A
    // succeeded zero-change tofu deploy whose override was cleared settles its
    // pending approval row cleanly.
    await (input.status === "succeeded"
      ? tx.approval.updateMany({
          where: {
            deploymentId,
            status: "pending",
            overrideDecidedAt: { not: null },
          },
          data: {
            status: "granted",
            actor: "delivery/zero-change-plan",
            reason: "Saved plan proposed zero changes",
            decidedAt: now,
          },
        })
      : tx.approval.updateMany({
          where: { deploymentId, status: "pending" },
          data: { status: "expired", decidedAt: now },
        }));
    if (!input.recoveryRequired)
      await releaseTerminalOwnership(tx, deploymentId);
    await audit(tx, actor, {
      action: `deployment.${input.status}`,
      entityId: deploymentId,
      requestId: id(),
    });
    return DeploymentSchema.parse(wire(updated));
  });
}

/**
 * The suppression a succeeded manual selection leaves behind (D3): every
 * automatic set revision of the service that exists when the operator's
 * choice is accepted, whichever origin composed it — a qualified build (R2)
 * or a tracking recomposition (R7) — so automatic selection does not revert
 * the choice, and only a newer one deploys. A host retirement is not a
 * version choice: it keeps the accepted candidate, so it does not freeze
 * newer automatic revisions. Revisions are monotonic per
 * service across lineages, so the newest automatic revision bounds every
 * set `automaticTarget` can return, a promotion source's included. It never
 * lowers an existing threshold, such as an alarm's (W2).
 *
 * The qualification lock orders this read after any qualification composing
 * a set; the set-revision lock every automatic composition takes orders it
 * after any other composer. Tracking recomposition runs only while accepting
 * a deployment, under the `delivery:claim` lock this transaction holds.
 */
/** A succeeded manual deploy or rollback. Host retirement is not one: it keeps the accepted candidate. */
export function manualVersionChoice(
  row: { automatic: boolean; kind: string },
  status: string,
): boolean {
  if (status !== "succeeded" || row.automatic) return false;
  switch (row.kind) {
    case "adopt-worker":
    case "repair-trmnl":
    case "retire-host":
    case "root-release":
    case "tofu-plan":
    case "tofu-apply":
    case "upgrade-control-plane":
      return false;
    default:
      return true;
  }
}

export async function manualSelectionBaseline(
  tx: Transaction,
  row: { automatic: boolean; serviceId: string; kind: string },
  status: string,
  current: number,
) {
  if (!manualVersionChoice(row, status)) return null;
  await lock(tx, `qualification:${row.serviceId}`);
  await lock(tx, `versionSet:${row.serviceId}`);
  const latest = await tx.versionSet.aggregate({
    where: { serviceId: row.serviceId, automatic: true },
    _max: { revision: true },
  });
  return Math.max(current, latest._max.revision ?? 0);
}
