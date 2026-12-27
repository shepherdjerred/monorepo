import { z } from "zod";
import { requireScope } from "#infrastructure/auth.ts";
import type { Delivery } from "#infrastructure/delivery.ts";
import { activeEnvironmentIds } from "#infrastructure/delivery-selection.ts";
import { ciIdentity } from "#infrastructure/qualification.ts";
import { warnMissingErrorsCheckIn } from "#infrastructure/errors-checkin.ts";
import type { createRecoveryInspector } from "#infrastructure/recovery.ts";
import {
  ComposeVersionSetSchema,
  FinishDeploymentSchema,
  PublishBuildSchema,
  StageRequestSchema,
  type Principal,
} from "#shared/contract.ts";

export const OrphanDeploymentSchema = z
  .object({
    workflowId: z.string().min(1),
    reason: z.string().min(1).max(4000),
    workflowStatus: z.enum([
      "COMPLETED",
      "FAILED",
      "CANCELED",
      "TERMINATED",
      "TIMED_OUT",
    ]),
  })
  .strict();
export type OrphanDeploymentInput = z.input<typeof OrphanDeploymentSchema>;

export const SubmittedWorkflowSchema = z
  .object({ workflowId: z.string().min(1) })
  .strict();
export type SubmittedWorkflowInput = z.input<typeof SubmittedWorkflowSchema>;

export type ExecutionHandlerDeps = {
  readonly delivery: Delivery;
  readonly ciOrigin: string;
  readonly ciRepositoryId: number;
  readonly writesEnabled: () => Promise<boolean>;
  readonly enabled: (environmentId: string) => Promise<void>;
  readonly inspectRecovery?: ReturnType<typeof createRecoveryInspector>;
  readonly errorsApiUrl?: string | undefined;
};

/**
 * Core build, version, dispatch and execution handlers shared between `app.ts`
 * REST routes and tRPC procedures so both enforce identical scope, admission,
 * and validation rules in the same order.
 */
export function createExecutionHandlers(deps: ExecutionHandlerDeps) {
  const { delivery, ciOrigin, ciRepositoryId, writesEnabled, enabled } = deps;
  return {
    async publishBuild(principal: Principal, readBody: () => Promise<unknown>) {
      requireScope(principal, "publish");
      const input = PublishBuildSchema.parse(await readBody());
      return await delivery.publish(
        input,
        principal,
        ciIdentity(input.ciUrl, ciOrigin, ciRepositoryId),
      );
    },
    async composeVersion(
      principal: Principal,
      readBody: () => Promise<unknown>,
    ) {
      requireScope(principal, "publish");
      return await delivery.compose(
        ComposeVersionSetSchema.parse(await readBody()),
        principal,
      );
    },
    async pendingDispatch(principal: Principal) {
      requireScope(principal, "execute");
      if (!(await writesEnabled())) return { deployments: [] };
      const allowed = await activeEnvironmentIds(delivery.database);
      const pending = await delivery.pending();
      return {
        deployments: pending.deployments.filter((entry) =>
          allowed.includes(entry.environmentId),
        ),
      };
    },
    async monitorDispatch(principal: Principal) {
      requireScope(principal, "execute");
      return await delivery.monitor();
    },
    async orphanDeployment(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      requireScope(principal, "execute");
      const input = OrphanDeploymentSchema.parse(await readBody());
      return await delivery.orphan(id, input, principal);
    },
    async reconcile(principal: Principal) {
      requireScope(principal, "execute");
      const result = await delivery.reconcile(
        await activeEnvironmentIds(delivery.database),
        principal,
      );
      const recoverySettled =
        deps.inspectRecovery === undefined
          ? []
          : await delivery.settleAutomaticRecovery(deps.inspectRecovery);
      return {
        ...result,
        ...(recoverySettled.length === 0 ? {} : { recoverySettled }),
      };
    },
    async submittedDispatch(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      requireScope(principal, "execute");
      const input = SubmittedWorkflowSchema.parse(await readBody());
      return await delivery.submitted(id, input.workflowId);
    },
    async recordStage(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      requireScope(principal, "execute");
      const input = StageRequestSchema.parse(await readBody());
      if (input.status === "running") {
        const detail = await delivery.detail(id);
        await enabled(detail.environment.id);
      }
      return await delivery.stage(id, input, principal);
    },
    async finishDeployment(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      requireScope(principal, "execute");
      const finished = await delivery.finish(
        id,
        FinishDeploymentSchema.parse(await readBody()),
        principal,
      );
      if (finished.status === "succeeded" && deps.errorsApiUrl !== undefined) {
        void warnMissingErrorsCheckIn({
          errorsApiUrl: deps.errorsApiUrl,
          component: finished.serviceId,
          release: finished.versionSetRevisionId,
          environment: finished.environmentId,
        });
      }
      return finished;
    },
  };
}
export type ExecutionHandlers = ReturnType<typeof createExecutionHandlers>;
