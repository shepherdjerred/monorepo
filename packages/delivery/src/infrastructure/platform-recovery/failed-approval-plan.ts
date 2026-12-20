import { DeliveryError } from "#domain/error.ts";
import { controlPlaneArtifact } from "#infrastructure/control-plane/policy.ts";
import { version, type Transaction } from "#infrastructure/delivery-data.ts";
import { fingerprint, required } from "#infrastructure/delivery-records.ts";
import { intentDetail } from "#infrastructure/recovery-intents.ts";
import {
  ApprovalWaitFailureSchema,
  PlatformRecoveryExecutionSourceSchema,
  type CompletePlatformRecovery,
  type PlatformRecoveryIntent,
  type RecordPlatformRecoveryPlan,
} from "#shared/platform-recovery-contract.ts";
import {
  recoveryWasReadOnly,
  requireExactPlanJobs,
  stalledAtUnapprovedPlan,
  verifiedOriginalPlan,
} from "./canceled-plan.ts";
import { platformIntentView } from "./context.ts";

type ExecutionSource = NonNullable<PlatformRecoveryIntent["executionSource"]>;

export function requireUnpinnedRecoveryApply(intent: PlatformRecoveryIntent) {
  if (intent.executionSource !== undefined)
    throw new DeliveryError(
      "FORBIDDEN",
      "Failed approval recovery proof cannot authorize apply",
    );
}

/** The regular worker release can accept a qualified executor while the
 * independent control-plane upgrade is blocked by this quarantine. */
export async function acceptedRecoveryExecutor(
  tx: Transaction,
  repositoryId: number,
): Promise<ExecutionSource> {
  const environment = await tx.environment.findUnique({
    where: { id: "temporal-workers/prod" },
  });
  if (environment?.acceptedDeploymentId == null)
    throw new DeliveryError("CONFLICT", "No accepted Temporal worker executor");
  const accepted = await tx.deployment.findUniqueOrThrow({
    where: { id: environment.acceptedDeploymentId },
  });
  if (
    environment.lifecycle !== "active" ||
    accepted.status !== "succeeded" ||
    accepted.environmentId !== environment.id ||
    accepted.versionSetRevisionId !== environment.acceptedVersionSetRevisionId
  )
    throw new DeliveryError("CONFLICT", "No accepted Temporal worker executor");
  const selected = await version(tx, accepted.versionSetRevisionId);
  const image = required(
    selected.components["image:temporal-worker"] ?? null,
    "Accepted Temporal worker image",
  );
  const { artifact, source } = await controlPlaneArtifact(
    tx,
    image.id,
    "image",
    repositoryId,
  );
  if (
    artifact.serviceId !== environment.serviceId ||
    artifact.runtimeDigests.length === 0
  )
    throw new DeliveryError(
      "CONFLICT",
      "Accepted worker lacks its own qualified runtime image",
    );
  return PlatformRecoveryExecutionSourceSchema.parse({
    acceptedDeploymentId: accepted.id,
    artifactId: artifact.id,
    buildId: source.id,
    sourceRevision: source.sourceRevision,
    imageDigest: artifact.digest,
  });
}

/** DB-side eligibility alone grants only proof collection. Temporal must prove
 * the exact failed approval activity before either executor can proceed. */
export async function failedApprovalPlatformPlan(
  tx: Transaction,
  deploymentId: string,
) {
  const row = await tx.deployment.findUnique({
    where: { id: deploymentId },
    include: { stages: true, approval: true, preparedPlatformPlan: true },
  });
  if (
    row?.status !== "failed" ||
    row.preparedPlatformPlan?.applyDeploymentId !== null ||
    row.approval !== null ||
    !isFailedApprovalWait(row)
  )
    return;
  const receipt = await verifiedOriginalPlan(
    tx,
    row,
    row.preparedPlatformPlan.receipt,
  );
  if (
    receipt?.stack !== "discord" ||
    Object.values(receipt.changes).every((count) => count === 0)
  )
    return;
  const history = await tx.recoveryIntent.findMany({
    where: { deploymentId, kind: "platform" },
  });
  const intents = history.map((entry) => platformIntentView(entry));
  if (!recoveryWasReadOnly(history, intents)) return;
  return { row, receipt, intents };
}

function isFailedApprovalWait(row: {
  id: string;
  recoveryRequired: boolean;
  platformSnapshot: unknown;
  controlPlaneSnapshot: unknown;
  workflowId: string | null;
  workflowRunId: string | null;
  stages: { key: string; status: string }[];
}) {
  return (
    row.recoveryRequired &&
    row.platformSnapshot === null &&
    row.controlPlaneSnapshot === null &&
    row.workflowId === `delivery/${row.id}` &&
    row.workflowRunId !== null &&
    row.stages.length === 2 &&
    stalledAtUnapprovedPlan(row.stages)
  );
}

export function failedApprovalPlanBinding(
  candidate: NonNullable<
    Awaited<ReturnType<typeof failedApprovalPlatformPlan>>
  >,
  executor: ExecutionSource,
) {
  const { row, receipt } = candidate;
  return {
    fingerprint: fingerprint({
      kind: "failed-reviewed-tofu-approval-wait",
      workflowId: row.workflowId,
      workflowRunId: row.workflowRunId,
      pipelineRevisionId: row.pipelineRevisionId,
      configurationId: row.configurationId,
      versionSetRevisionId: row.versionSetRevisionId,
      executor,
      receipt,
    }),
    planDigest: receipt.planDigest,
    state: receipt.state,
  };
}

export async function verifyFailedApprovalPlanReceipt(
  tx: Transaction,
  intent: PlatformRecoveryIntent,
  input: RecordPlatformRecoveryPlan,
) {
  if (
    intent.executionSource === undefined &&
    input.approvalWaitFailure === undefined
  )
    return;
  const candidate = await failedApprovalPlatformPlan(tx, intent.deploymentId);
  const failure = input.approvalWaitFailure;
  if (
    candidate === undefined ||
    failure === undefined ||
    intent.executionSource === undefined ||
    failure.workflowId !== candidate.row.workflowId ||
    failure.runId !== candidate.row.workflowRunId ||
    fingerprint(input.receipt.state) !== fingerprint(candidate.receipt.state)
  )
    throw new DeliveryError(
      "CONFLICT",
      "Read-only plan lacks the exact failed approval run and unchanged state",
    );
}

export async function verifyFailedApprovalPlanSettlement(
  tx: Transaction,
  intent: PlatformRecoveryIntent,
  stored: Parameters<typeof intentDetail>[0],
  input: CompletePlatformRecovery,
) {
  if (
    intent.executionSource === undefined &&
    input.settlement.state !== "failedApprovalPlan"
  )
    return;
  const savedFailure = ApprovalWaitFailureSchema.safeParse(
    intentDetail(stored)["approvalWaitFailure"],
  );
  const candidate = await failedApprovalPlatformPlan(tx, intent.deploymentId);
  const proof = intent.planReceipt;
  const { settlement } = input;
  if (
    candidate === undefined ||
    proof === null ||
    intent.executionSource === undefined ||
    settlement.state !== "failedApprovalPlan" ||
    !savedFailure.success ||
    !sameFailedApprovalRun(
      input,
      candidate.row.workflowRunId,
      savedFailure.data,
    ) ||
    settlement.fingerprint !==
      failedApprovalPlanBinding(candidate, intent.executionSource)
        .fingerprint ||
    fingerprint(settlement.observedTofuState) !==
      fingerprint(candidate.receipt.state) ||
    fingerprint(proof.state) !== fingerprint(candidate.receipt.state) ||
    Date.parse(proof.createdAt) < Date.now() - 60_000 ||
    Date.parse(proof.createdAt) > Date.parse(input.observedAt)
  )
    throw new DeliveryError(
      "CONFLICT",
      "Failed approval settlement requires the exact closed run and a fresh independent plan at unchanged state",
    );
  requireExactPlanJobs(
    candidate.receipt.nativeJob,
    proof.nativeJob,
    candidate.intents,
    input.nativeJobs,
  );
}

function sameFailedApprovalRun(
  input: CompletePlatformRecovery,
  runId: string | null,
  savedFailure: NonNullable<PlatformRecoveryIntent["approvalWaitFailure"]>,
) {
  const { settlement, sourceWorkflow } = input;
  return (
    settlement.state === "failedApprovalPlan" &&
    sourceWorkflow.status === "FAILED" &&
    sourceWorkflow.runId === runId &&
    savedFailure.runId === sourceWorkflow.runId &&
    savedFailure.workflowId === sourceWorkflow.workflowId &&
    fingerprint(savedFailure) === fingerprint(settlement.approvalWaitFailure)
  );
}
