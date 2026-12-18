import { DeliveryError } from "#domain/error.ts";
import type { Principal } from "#shared/contract.ts";
import { audit, lock, required } from "#infrastructure/delivery-records.ts";
import type { DeliveryContext } from "#infrastructure/delivery-context.ts";
import { createDeployment } from "#infrastructure/delivery-requests.ts";
import { environment, id } from "#infrastructure/delivery-data.ts";
import type { RetirementReplacement } from "./retirement-precedence.ts";
import { releaseTerminalOwnership } from "#infrastructure/terminal-ownership.ts";

export async function supersedeQueuedAutomatic(
  this: DeliveryContext,
  deploymentId: string,
  targetId: string,
  actor: Principal,
) {
  return this.database.$transaction(async (tx) => {
    await lock(tx, "delivery:claim");
    await lock(tx, `deployment:${deploymentId}`);
    const row = required(
      await tx.deployment.findUnique({
        where: { id: deploymentId },
        include: { approval: true },
      }),
      "Deployment",
    );
    await lock(tx, `environment:${row.environmentId}`);
    const env = await environment(tx, row.environmentId);
    // Only automatic requests that are queued or awaiting an undecided
    // approval coalesce (model D3); a granted approval is never superseded.
    if (
      !["queued", "awaiting_approval"].includes(row.status) ||
      !row.automatic ||
      (row.approval !== null && row.approval.status !== "pending") ||
      env.activeDeploymentId !== null
    )
      return false;
    await tx.deployment.update({
      where: { id: deploymentId },
      data: {
        status: "canceled",
        cancelRequested: true,
        finishedAt: new Date(),
        message: `Superseded before execution by version set ${targetId}`,
      },
    });
    await tx.outbox.deleteMany({ where: { deploymentId } });
    await tx.approval.updateMany({
      where: { deploymentId, status: "pending" },
      data: { status: "expired", decidedAt: new Date() },
    });
    await releaseTerminalOwnership(tx, deploymentId);
    await audit(tx, actor, {
      action: "deployment.superseded",
      entityId: deploymentId,
      requestId: id(),
      metadata: { targetId },
    });
    return true;
  });
}

export async function lastTerminalId(
  database: DeliveryContext["database"],
  environmentId: string,
) {
  const row = await database.deployment.findFirst({
    where: {
      environmentId,
      status: { in: ["succeeded", "failed", "canceled"] },
    },
    orderBy: [{ finishedAt: "desc" }, { createdAt: "desc" }],
    select: { id: true },
  });
  return row?.id ?? "initial";
}

export async function submitAutomatic(
  delivery: DeliveryContext,
  input: Parameters<typeof createDeployment>[0],
  actor: Principal,
  replacement?: RetirementReplacement,
) {
  try {
    return await createDeployment.call(
      delivery,
      input,
      actor,
      replacement ?? true,
    );
  } catch (error) {
    if (error instanceof DeliveryError && error.code === "CONFLICT")
      return null;
    throw error;
  }
}
