import type { inferRouterInputs } from "@trpc/server";
import { DeploymentSchema, StageSchema } from "#shared/contract.ts";
import { ApprovalV2Schema } from "#shared/model/approval-contract.ts";
import { DeploymentV2Schema } from "#shared/model/route-contract.ts";
import type { AppRouter } from "#shared/trpc-contract.ts";
import { trpcClient } from "./trpc.ts";

type Inputs = inferRouterInputs<AppRouter>;

/**
 * The release actions the pages take, over tRPC. Each sends its REST twin's
 * body unchanged (`body`, beside the path's `id`) and checks the answer
 * against the schema the REST client read it with.
 */
export const release = {
  /** `POST /deployments` */
  request: async (input: Inputs["deployment"]["request"]) =>
    DeploymentV2Schema.parse(await trpcClient.deployment.request.mutate(input)),
  /** `POST /deployments/:id/approval` */
  approve: async (input: Inputs["deployment"]["approve"]) =>
    ApprovalV2Schema.parse(await trpcClient.deployment.approve.mutate(input)),
  /** `POST /deployments/:id/plan-approval` */
  approvePlan: async (input: Inputs["deployment"]["approvePlan"]) =>
    StageSchema.parse(await trpcClient.deployment.approvePlan.mutate(input)),
  /** `POST /deployments/:id/cancel` */
  cancel: async (input: Inputs["deployment"]["cancel"]) =>
    DeploymentSchema.parse(await trpcClient.deployment.cancel.mutate(input)),
  /** `POST /deployments/:id/retry` */
  retry: async (input: Inputs["deployment"]["retry"]) =>
    DeploymentSchema.parse(await trpcClient.deployment.retry.mutate(input)),
  /** `POST /platform/deployments` */
  requestPlatform: async (input: Inputs["platform"]["request"]) =>
    DeploymentSchema.parse(await trpcClient.platform.request.mutate(input)),
  /** `POST /platform-recovery/:id/approve` */
  decidePlatformRecovery: (input: Inputs["platformRecovery"]["decide"]) =>
    trpcClient.platformRecovery.decide.mutate(input),
  /** `POST /workers/:id/retire` */
  retireWorker: async (input: Inputs["workers"]["retire"]) =>
    DeploymentSchema.parse(await trpcClient.workers.retire.mutate(input)),
};
