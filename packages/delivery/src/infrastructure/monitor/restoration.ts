import type { Deployment } from "#generated/prisma/client.ts";
import { DeliveryError } from "#domain/error.ts";
import {
  deliveryWorkflowId,
  type Principal,
  PipelineRevisionSchema,
} from "#shared/contract.ts";
import { monitorOf } from "#shared/model/recipe-view.ts";
import type { DeliveryContext } from "#infrastructure/delivery-context.ts";
import { createDeployment } from "#infrastructure/delivery-requests.ts";
import { id } from "#infrastructure/delivery-data.ts";
import {
  audit,
  lock,
  required,
  wire,
} from "#infrastructure/delivery-records.ts";
import { ACCEPTING_KINDS } from "#infrastructure/selection/source-acceptance.ts";
import { rollbackCandidates } from "#infrastructure/selection/candidates.ts";
import { watchAnchor, watchChain } from "./monitor.ts";

type Row = {
  id: string;
  environmentId: string;
  versionSetRevisionId: string;
  pipelineRevisionId: string;
  configurationId: string;
  finishedAt: Date | null;
};

type DeploymentWithApproval = Deployment & {
  approval: {
    status: string;
    actor: string | null;
    reason: string | null;
  } | null;
};

export type AlarmedWatchScope = {
  anchor: Deployment;
  deploymentIds: string[];
};

function sameSelection(left: Row, right: Row) {
  return (
    left.versionSetRevisionId === right.versionSetRevisionId &&
    left.pipelineRevisionId === right.pipelineRevisionId &&
    left.configurationId === right.configurationId
  );
}

/**
 * Every deployment id in the alarmed watch chain (`[alarmed, ..., anchor]`),
 * so rollback requests and hold decisions are idempotent across host
 * retirements that carry an already-alarmed watch (W1, W2).
 */
export async function alarmedWatchScope(
  database: DeliveryContext["database"],
  alarmed: Deployment,
): Promise<AlarmedWatchScope> {
  const chain = await watchChain(database, alarmed);
  return {
    anchor: chain.at(-1) ?? alarmed,
    deploymentIds: chain.map((entry) => entry.id),
  };
}

/**
 * The selection-introducing deployment behind `row` (W1). A `retire-host`
 * changes no selection and is exempt from approval (H1), so automatic
 * restoration never targets the retirement row itself; instead it resolves
 * back to the watch anchor that introduced (and holds any approval for) the
 * settled selection.
 */
async function selectionSource(
  database: DeliveryContext["database"],
  row: DeploymentWithApproval,
): Promise<DeploymentWithApproval | null> {
  if (row.kind !== "retire-host") return row;
  const anchor = await watchAnchor(database, row);
  if (anchor.kind === "retire-host") return null;
  return database.deployment.findUnique({
    where: { id: anchor.id },
    include: { approval: true },
  });
}

/** The last settled selection D9 permits, newest first; null holds the environment. */
async function restorationTarget(this: DeliveryContext, alarmed: Row) {
  const candidates = await rollbackCandidates(
    this.database,
    alarmed.environmentId,
    await this.policy.rollbackWindowDays(),
  );
  const eligible = new Set(
    candidates
      .filter((candidate) => candidate.eligible)
      .map((candidate) => candidate.deploymentId),
  );
  const earlier = await this.database.deployment.findMany({
    where: {
      environmentId: alarmed.environmentId,
      status: "succeeded",
      kind: { in: ACCEPTING_KINDS },
      monitorState: { in: ["settled", "unmonitored"] },
      finishedAt: { lt: alarmed.finishedAt ?? new Date(0) },
    },
    orderBy: [{ finishedAt: "desc" }, { createdAt: "desc" }],
    include: { approval: true },
  });
  const seen = new Set<string>();
  for (const row of earlier) {
    const target = await selectionSource(this.database, row);
    if (target?.status !== "succeeded") continue;
    if (seen.has(target.id)) continue;
    seen.add(target.id);
    if (eligible.has(target.id) && !sameSelection(target, alarmed)) {
      return target;
    }
  }
  return null;
}

async function hold(
  this: DeliveryContext,
  scope: AlarmedWatchScope,
  actor: Principal,
  reason: string,
) {
  await this.database.$transaction(async (tx) => {
    await lock(tx, `deployment:${scope.anchor.id}`);
    const held = await tx.audit.findFirst({
      where: {
        entityId: { in: scope.deploymentIds },
        action: "monitor.held",
      },
    });
    if (held === null)
      await audit(tx, actor, {
        action: "monitor.held",
        entityId: scope.anchor.id,
        requestId: id(),
        metadata: { reason },
      });
  });
  return null;
}

/**
 * W2, H5: an alarm under `automatic` policy requests a rollback to the last
 * settled selection D9 permits, authorised by a restoration approval that
 * carries the restored selection's own approver where policy requires one.
 * With no permitted candidate the environment is held for an operator.
 * Idempotent: the request id and hold record name the alarmed watch anchor.
 */
export async function requestMonitorRollback(
  this: DeliveryContext,
  alarmedId: string,
  actor: Principal,
) {
  const alarmed = await this.database.deployment.findUniqueOrThrow({
    where: { id: alarmedId },
  });
  const env = await this.database.environment.findUniqueOrThrow({
    where: { id: alarmed.environmentId },
  });
  if (
    alarmed.monitorState !== "alarmed" ||
    env.acceptedDeploymentId !== alarmed.id
  )
    return null;
  const monitor = monitorOf(
    PipelineRevisionSchema.parse(
      wire(
        required(
          await this.database.pipeline.findUnique({
            where: { id: alarmed.pipelineRevisionId },
          }),
          "Recipe",
        ),
      ),
    ).definition,
  );
  if (monitor?.policy !== "automatic") return null;
  const scope = await alarmedWatchScope(this.database, alarmed);
  const alreadyHeld = await this.database.audit.findFirst({
    where: {
      entityId: { in: scope.deploymentIds },
      action: "monitor.held",
    },
    select: { id: true },
  });
  if (alreadyHeld !== null) return null;
  const target = await restorationTarget.call(this, alarmed);
  if (target === null)
    return hold.call(
      this,
      scope,
      actor,
      "no settled selection is a permitted rollback candidate",
    );
  const grant = target.approval;
  if (env.approvalPolicy === "required" && grant?.status !== "granted")
    return hold.call(
      this,
      scope,
      actor,
      `restoration target ${target.id} was never approved`,
    );
  const existingRequest = await this.database.request.findFirst({
    where: {
      id: {
        in: scope.deploymentIds.map((entry) => `monitor/${entry}/rollback`),
      },
    },
    select: { id: true },
  });
  const deployment = await createDeployment.call(
    this,
    {
      requestId: existingRequest?.id ?? `monitor/${scope.anchor.id}/rollback`,
      environmentId: env.id,
      expectedGeneration: env.generation,
      kind: "rollback",
      selectionDeploymentId: target.id,
      message: `Automatic rollback after ${scope.anchor.id} alarmed`,
    },
    actor,
    true,
  );
  if (grant === null || deployment.status !== "awaiting_approval")
    return deployment;
  return this.database.$transaction(async (tx) => {
    await lock(tx, `deployment:${deployment.id}`);
    const pending = await tx.approval.findUniqueOrThrow({
      where: { deploymentId: deployment.id },
    });
    if (pending.status !== "pending") return deployment;
    if (grant.actor === null || grant.reason === null)
      throw new DeliveryError(
        "CONFLICT",
        "Restored approval lost its approver",
      );
    const now = new Date();
    await tx.approval.update({
      where: { id: pending.id },
      data: {
        status: "granted",
        actor: grant.actor,
        reason: `Restoration of ${target.id}, approved by ${grant.actor}: ${grant.reason}`,
        decidedAt: now,
        restorationOfDeploymentId: target.id,
      },
    });
    const queued = await tx.deployment.update({
      where: { id: deployment.id },
      data: { status: "queued" },
    });
    await tx.outbox.create({
      data: {
        deploymentId: deployment.id,
        workflowId: deliveryWorkflowId(deployment.id),
      },
    });
    await audit(tx, actor, {
      action: "deployment.restoration_approved",
      entityId: deployment.id,
      requestId: id(),
      metadata: { restoredDeploymentId: target.id, approver: grant.actor },
    });
    return queued;
  });
}
