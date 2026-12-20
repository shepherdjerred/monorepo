import { tofuStackPolicy } from "@shepherdjerred/ops-model/platform-policy.ts";
import { DeliveryError } from "#domain/error.ts";
import type { Transaction } from "#infrastructure/delivery-data.ts";
import { fingerprint } from "#infrastructure/delivery-records.ts";
import { modelTofuSource } from "#infrastructure/platform/plans.ts";
import { intentDetail } from "#infrastructure/recovery-intents.ts";
import {
  TofuPlanReceiptSchema,
  type TofuPlanReceipt,
} from "#shared/platform-contract.ts";
import type { CompletePlatformRecovery } from "#shared/platform-recovery-contract.ts";
import {
  PLAN_APPROVAL_STAGE_KEY,
  stepStageKey,
} from "#shared/model/stage-keys.ts";
import { platformIntentView } from "./context.ts";

function matchesFrozenPlan(
  receipt: TofuPlanReceipt,
  source: Pick<TofuPlanReceipt, "stack" | "sourceBuildId" | "sourceRevision">,
  deploymentId: string,
) {
  return (
    receipt.deploymentId === deploymentId &&
    receipt.nativeJob.requestId === deploymentId &&
    receipt.stack === source.stack &&
    receipt.sourceBuildId === source.sourceBuildId &&
    receipt.sourceRevision === source.sourceRevision
  );
}

export function stalledAtUnapprovedPlan(
  stages: { key: string; status: string }[],
) {
  return (
    !stages.some(
      ({ key }) => key === PLAN_APPROVAL_STAGE_KEY || key.endsWith("apply"),
    ) &&
    stages.some(
      ({ key, status }) =>
        key === stepStageKey("step", "approve") && status === "running",
    )
  );
}

export function recoveryWasReadOnly(
  history: Parameters<typeof intentDetail>[0][],
  intents: ReturnType<typeof platformIntentView>[],
) {
  return (
    !history.some((entry) => intentDetail(entry)["applyAdmittedAt"] != null) &&
    intents.every(
      ({ planApproval, nativeReceipts }) =>
        planApproval === null &&
        nativeReceipts.every(({ action }) => action !== "apply"),
    )
  );
}

export async function verifiedOriginalPlan(
  tx: Transaction,
  row: {
    id: string;
    pipelineRevisionId: string;
    versionSetRevisionId: string;
    stages: { key: string; status: string; operationId: string }[];
  },
  rawReceipt: unknown,
) {
  const source = await modelTofuSource(tx, row);
  if (source === null || tofuStackPolicy(source.stack).mode !== "reviewed-plan")
    return;
  const receipt = TofuPlanReceiptSchema.parse(rawReceipt);
  if (
    !matchesFrozenPlan(receipt, source, row.id) ||
    !row.stages.some(
      ({ key, status, operationId }) =>
        key === stepStageKey("step", "plan") &&
        status === "succeeded" &&
        operationId === receipt.nativeJob.name,
    )
  )
    return;
  return receipt;
}

/** An original reviewed plan that lost all authority before apply. */
export async function canceledPlatformPlan(
  tx: Transaction,
  deploymentId: string,
) {
  const row = await tx.deployment.findUnique({
    where: { id: deploymentId },
    include: { stages: true, approval: true, preparedPlatformPlan: true },
  });
  if (
    row?.status !== "canceled" ||
    !row.cancelRequested ||
    !row.recoveryRequired ||
    row.platformSnapshot !== null ||
    row.controlPlaneSnapshot !== null ||
    row.workflowId !== `delivery/${row.id}` ||
    row.workflowRunId === null ||
    row.approval !== null ||
    row.preparedPlatformPlan?.applyDeploymentId !== null ||
    !stalledAtUnapprovedPlan(row.stages)
  )
    return;

  const receipt = await verifiedOriginalPlan(
    tx,
    row,
    row.preparedPlatformPlan.receipt,
  );
  if (receipt === undefined) return;

  const history = await tx.recoveryIntent.findMany({
    where: { deploymentId, kind: "platform" },
  });
  const intents = history.map((entry) => platformIntentView(entry));
  if (!recoveryWasReadOnly(history, intents)) return;

  return {
    fingerprint: fingerprint({
      kind: "canceled-reviewed-tofu-plan",
      workflowId: row.workflowId,
      workflowRunId: row.workflowRunId,
      pipelineRevisionId: row.pipelineRevisionId,
      configurationId: row.configurationId,
      versionSetRevisionId: row.versionSetRevisionId,
      receipt,
    }),
    receipt,
    workflowRunId: row.workflowRunId,
    intents,
  };
}

export async function requireRecoveryPlanCanApply(
  tx: Transaction,
  deploymentId: string,
  intent: Parameters<typeof intentDetail>[0],
) {
  if (
    intentDetail(intent)["canceledPlanProof"] === true ||
    (await canceledPlatformPlan(tx, deploymentId)) !== undefined
  )
    throw new DeliveryError(
      "FORBIDDEN",
      "A canceled saved plan can produce only a read-only recovery proof",
    );
}

export function requireExactPlanJobs(
  original: TofuPlanReceipt["nativeJob"],
  proof: TofuPlanReceipt["nativeJob"],
  history: ReturnType<typeof platformIntentView>[],
  jobs: CompletePlatformRecovery["nativeJobs"],
) {
  const expected = new Set(
    [
      original,
      ...history.flatMap(({ nativeReceipts }) =>
        nativeReceipts.map(({ receipt }) => receipt),
      ),
    ].map((job) => fingerprint(job)),
  );
  const observed = new Map(
    jobs.map(({ status, podsAbsent: _podsAbsent, ...identity }) => [
      fingerprint(identity),
      status,
    ]),
  );
  if (
    observed.size !== jobs.length ||
    observed.size !== expected.size ||
    [...expected].some((identity) => !observed.has(identity)) ||
    [original, proof].some(
      (receipt) => observed.get(fingerprint(receipt)) !== "Complete",
    )
  )
    throw new DeliveryError(
      "CONFLICT",
      "Canceled plan recovery requires both successful plan Jobs and no unrecognized native Job",
    );
}

/** Recompute eligibility and bind both native receipts while ownership is locked. */
export async function verifyCanceledPlanSettlement(
  tx: Transaction,
  deploymentId: string,
  stored: Parameters<typeof intentDetail>[0] & { id: string },
  input: CompletePlatformRecovery,
) {
  if (input.settlement.state !== "canceledPlan") return;
  const canceled = await canceledPlatformPlan(tx, deploymentId);
  const proof = canceled?.intents.find(
    ({ id }) => id === stored.id,
  )?.planReceipt;
  if (
    canceled === undefined ||
    proof == null ||
    intentDetail(stored)["canceledPlanProof"] !== true ||
    input.settlement.fingerprint !== canceled.fingerprint ||
    input.sourceWorkflow.runId !== canceled.workflowRunId ||
    fingerprint(input.settlement.observedTofuState) !==
      fingerprint(canceled.receipt.state) ||
    fingerprint(proof.state) !== fingerprint(canceled.receipt.state) ||
    Date.parse(proof.createdAt) < Date.now() - 60_000 ||
    Date.parse(proof.createdAt) > Date.parse(input.observedAt)
  )
    throw new DeliveryError(
      "CONFLICT",
      "Canceled plan recovery requires the exact closed Workflow and a recent independent plan at the unchanged state lineage and serial",
    );

  requireExactPlanJobs(
    canceled.receipt.nativeJob,
    proof.nativeJob,
    canceled.intents,
    input.nativeJobs,
  );
}
