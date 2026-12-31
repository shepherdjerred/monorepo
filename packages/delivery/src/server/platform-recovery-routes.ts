import type { Hono } from "hono";
import type { Delivery } from "#infrastructure/delivery.ts";
import type { ReleaseActions } from "./browser/release-actions.ts";
import {
  RequestPlatformRecoverySchema,
  CompletePlatformRecoverySchema,
  FailPlatformRecoverySchema,
  RecordPlatformRecoveryPlanSchema,
  PlatformRecoveryNativeReceiptSchema,
  AdmitPlatformRecoveryApplySchema,
  type Principal,
} from "#shared/contract.ts";

import { SubmittedWorkflowSchema } from "./handlers/execution-handlers.ts";

export function createPlatformRecoveryHandlers(
  delivery: Delivery,
  enabled: (environmentId: string) => Promise<void>,
  actions: ReleaseActions,
) {
  return {
    actions,
    async request(
      principal: Principal,
      deploymentId: string,
      readBody: () => Promise<unknown>,
    ) {
      return await delivery.requestPlatformRecovery(
        deploymentId,
        RequestPlatformRecoverySchema.parse(await readBody()),
        principal,
      );
    },
    pending(principal: Principal) {
      return delivery.pendingPlatformRecovery(principal);
    },
    detail(principal: Principal, id: string) {
      return delivery.platformRecovery(id, principal);
    },
    async submitted(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      const body = SubmittedWorkflowSchema.parse(await readBody());
      return await delivery.submittedPlatformRecovery(
        id,
        body.workflowId,
        principal,
      );
    },
    async complete(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      return await delivery.completePlatformRecovery(
        id,
        CompletePlatformRecoverySchema.parse(await readBody()),
        principal,
      );
    },
    async fail(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      return await delivery.failPlatformRecovery(
        id,
        FailPlatformRecoverySchema.parse(await readBody()).message,
        principal,
      );
    },
    async recordNative(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      return await delivery.recordPlatformRecoveryNative(
        id,
        PlatformRecoveryNativeReceiptSchema.parse(await readBody()),
        principal,
      );
    },
    async recordPlan(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      return await delivery.recordPlatformRecoveryPlan(
        id,
        RecordPlatformRecoveryPlanSchema.parse(await readBody()),
        principal,
      );
    },
    plan(principal: Principal, id: string) {
      return delivery.platformRecoveryPlan(id, principal);
    },
    async admitApply(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      const context = await delivery.platformRecovery(id, principal);
      await enabled(context.deployment.environment.id);
      return await delivery.admitPlatformRecoveryApply(
        id,
        AdmitPlatformRecoveryApplySchema.parse(await readBody()),
        principal,
      );
    },
  };
}
export type PlatformRecoveryHandlers = ReturnType<
  typeof createPlatformRecoveryHandlers
>;

export function registerPlatformRecoveryRoutes<
  E extends { Variables: { principal: Principal; requestId: string } },
>(app: Hono<E>, handlers: PlatformRecoveryHandlers) {
  app.post("/api/v1/deployments/:id/platform-recovery", async (c) =>
    c.json(
      await handlers.request(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
      201,
    ),
  );
  app.get("/api/v1/platform-recovery/pending", async (c) =>
    c.json(await handlers.pending(c.get("principal"))),
  );
  app.get("/api/v1/platform-recovery/:id", async (c) =>
    c.json(await handlers.detail(c.get("principal"), c.req.param("id"))),
  );
  app.post("/api/v1/platform-recovery/:id/submitted", async (c) =>
    c.json(
      await handlers.submitted(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/platform-recovery/:id/complete", async (c) =>
    c.json(
      await handlers.complete(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/platform-recovery/:id/fail", async (c) =>
    c.json(
      await handlers.fail(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/platform-recovery/:id/native", async (c) =>
    c.json(
      await handlers.recordNative(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/platform-recovery/:id/plan", async (c) =>
    c.json(
      await handlers.recordPlan(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.get("/api/v1/platform-recovery/:id/plan", async (c) =>
    c.json(await handlers.plan(c.get("principal"), c.req.param("id"))),
  );
  app.post("/api/v1/platform-recovery/:id/approve", async (c) =>
    c.json(
      await handlers.actions.decidePlatformRecoveryPlan(
        c.get("principal"),
        c.req.param("id"),
        () => c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/platform-recovery/:id/admit-apply", async (c) =>
    c.json(
      await handlers.admitApply(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
}
