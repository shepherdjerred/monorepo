import { z } from "zod";
import { DeliveryError } from "#domain/error.ts";
import { requireScope } from "#infrastructure/auth.ts";
import { RetrySchema } from "#infrastructure/delivery.ts";
import type { Delivery } from "#infrastructure/delivery.ts";
import { required } from "#infrastructure/delivery-records.ts";
import { environment } from "#infrastructure/delivery-data.ts";
import { rollbackCandidates } from "#infrastructure/selection/candidates.ts";
import { retryRequest } from "#infrastructure/selection/request.ts";
import {
  approvalById,
  deploymentViewById,
} from "#infrastructure/selection/views.ts";
import {
  ApprovePlatformRecoveryPlanSchema,
  CreateDeploymentSchema,
  CreatePlatformDeploymentSchema,
  RetireWorkerVersionSchema,
  type Principal,
} from "#shared/contract.ts";
import { CreateDeploymentV2Schema } from "#shared/deployment-request-contract.ts";
import { ApprovalV2InputSchema } from "#shared/model/approval-contract.ts";
import { ApproveTofuPlanSchema } from "#shared/model/route-contract.ts";
import { RollbackCandidatesSchema } from "#shared/model/selection-contract.ts";

/**
 * The release actions the browser takes, and the reads behind them, as one
 * handler each. The REST route and the tRPC procedure for an action both call
 * it, so the two answer the same request with the same checks in the same
 * order: scope, then the body, then admission, then the write.
 */
export type ReleaseActionDeps = {
  readonly delivery: Delivery;
  /** Refuses an environment whose catalog lifecycle no longer admits. */
  readonly enabled: (environmentId: string) => Promise<void>;
};

/** The request body, read only once the caller is known to be allowed. */
export type RequestBody = () => Promise<unknown>;

/**
 * Host-only worker adoption keeps its v1 request and needs `admin`; every
 * other kind is a model request (4.12) and needs `deploy`.
 */
async function authorizedDeploymentInput(
  principal: Principal,
  read: RequestBody,
) {
  if (!principal.scopes.includes("admin")) requireScope(principal, "deploy");
  const raw = await read();
  if (
    z.object({ kind: z.string() }).loose().parse(raw).kind === "adopt-worker"
  ) {
    requireScope(principal, "admin");
    return CreateDeploymentSchema.parse(raw);
  }
  requireScope(principal, "deploy");
  return CreateDeploymentV2Schema.parse(raw);
}

export function releaseActions({ delivery, enabled }: ReleaseActionDeps) {
  return {
    /** `deploy`, `promote`, `rollback`, `rebind` and the other model kinds. */
    async requestDeployment(principal: Principal, body: RequestBody) {
      const input = await authorizedDeploymentInput(principal, body);
      await enabled(input.environmentId);
      const created = await delivery.createDeployment(input, principal);
      return await deploymentViewById(delivery.database, created.id);
    },
    /** A human decision on the frozen selection (H4). */
    async approve(principal: Principal, id: string, body: RequestBody) {
      requireScope(principal, "approve");
      const input = ApprovalV2InputSchema.parse(await body());
      const detail = await delivery.detail(id);
      await enabled(detail.environment.id);
      await delivery.approve(detail.deployment.id, input, principal);
      return await approvalById(delivery.database, detail.deployment.id);
    },
    async cancel(principal: Principal, id: string) {
      requireScope(principal, "deploy");
      return await delivery.cancel(id, principal);
    },
    async retry(principal: Principal, id: string, body: RequestBody) {
      requireScope(principal, "deploy");
      const input = RetrySchema.parse(await body());
      const detail = await delivery.detail(id);
      await enabled(detail.environment.id);
      if (!["failed", "canceled"].includes(detail.deployment.status))
        throw new DeliveryError(
          "CONFLICT",
          "Only failed or canceled deployments can be retried",
        );
      return await delivery.createDeployment(
        { ...input, ...retryRequest(detail) },
        principal,
      );
    },
    /** The exact unexpired saved plan a `tofu` recipe's approve step waits for. */
    async approvePlan(principal: Principal, id: string, body: RequestBody) {
      return await delivery.approveTofuPlan(
        id,
        ApproveTofuPlanSchema.parse(await body()),
        principal,
      );
    },
    async requestPlatformDeployment(principal: Principal, body: RequestBody) {
      const input = CreatePlatformDeploymentSchema.parse(await body());
      await enabled(input.environmentId);
      return await delivery.createPlatformDeployment(input, principal);
    },
    async decidePlatformRecoveryPlan(
      principal: Principal,
      id: string,
      body: RequestBody,
    ) {
      return await delivery.approvePlatformRecoveryPlan(
        id,
        ApprovePlatformRecoveryPlanSchema.parse(await body()),
        principal,
      );
    },
    async retireWorker(principal: Principal, id: string, body: RequestBody) {
      requireScope(principal, "deploy");
      const worker = required(
        await delivery.database.workerVersion.findUnique({ where: { id } }),
        "Worker version",
      );
      await enabled(worker.environmentId);
      return await delivery.retireWorker(
        worker.id,
        RetireWorkerVersionSchema.parse(await body()),
        principal,
      );
    },
    /** Previously accepted selections and why each excluded one is excluded (D9). */
    async rollbackCandidates(principal: Principal, environmentId: string) {
      requireScope(principal, "read");
      const env = await environment(delivery.database, environmentId);
      return RollbackCandidatesSchema.parse({
        candidates: await rollbackCandidates(
          delivery.database,
          env.id,
          await delivery.policy.rollbackWindowDays(),
        ),
      });
    },
  };
}
export type ReleaseActions = ReturnType<typeof releaseActions>;
