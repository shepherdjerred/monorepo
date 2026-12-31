import { z } from "zod";
import type { Hono } from "hono";
import type { Delivery } from "#infrastructure/delivery.ts";
import {
  RequestContentRecoverySchema,
  ContentRecoveryNativeReceiptSchema,
  DispatchBarrierSchema,
  ContentRecoveryOwnershipSchema,
  AdmitContentRecoveryRepairSchema,
  CompleteContentRecoverySchema,
  ContentBarrierRestorationSchema,
  type Principal,
} from "#shared/contract.ts";

const FailContentRecoverySchema = z.strictObject({
  message: z.string().min(1).max(4000),
});

export function createContentRecoveryHandlers(
  delivery: Delivery,
  enabled: (environmentId: string) => Promise<void>,
) {
  return {
    async request(
      principal: Principal,
      deploymentId: string,
      readBody: () => Promise<unknown>,
    ) {
      return await delivery.requestContentRecovery(
        deploymentId,
        RequestContentRecoverySchema.parse(await readBody()),
        principal,
      );
    },
    detail(principal: Principal, id: string) {
      return delivery.contentRecovery(id, principal);
    },
    async recordNative(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      return await delivery.recordContentRecoveryNative(
        id,
        ContentRecoveryNativeReceiptSchema.parse(await readBody()),
        principal,
      );
    },
    async recordBarrier(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      return await delivery.recordContentRecoveryBarrier(
        id,
        DispatchBarrierSchema.parse(await readBody()),
        principal,
      );
    },
    async admitRepair(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      const context = await delivery.contentRecovery(id, principal);
      await enabled(context.deployment.environment.id);
      return await delivery.admitContentRecoveryRepair(
        id,
        AdmitContentRecoveryRepairSchema.parse(await readBody()),
        principal,
      );
    },
    async complete(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      return await delivery.completeContentRecovery(
        id,
        CompleteContentRecoverySchema.parse(await readBody()),
        principal,
      );
    },
    async fail(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      const { message } = FailContentRecoverySchema.parse(await readBody());
      return await delivery.failContentRecovery(id, message, principal);
    },
    async admitRestore(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      return await delivery.admitContentRecoveryRestore(
        id,
        ContentRecoveryOwnershipSchema.parse(await readBody()),
        principal,
      );
    },
    async restored(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      return await delivery.restoredContentRecovery(
        id,
        ContentBarrierRestorationSchema.parse(await readBody()),
        principal,
      );
    },
  };
}
export type ContentRecoveryHandlers = ReturnType<
  typeof createContentRecoveryHandlers
>;

export function registerContentRecoveryRoutes<
  E extends { Variables: { principal: Principal; requestId: string } },
>(app: Hono<E>, handlers: ContentRecoveryHandlers) {
  app.post("/api/v1/deployments/:id/content-recovery", async (c) =>
    c.json(
      await handlers.request(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
      201,
    ),
  );
  app.get("/api/v1/content-recovery/:id", async (c) =>
    c.json(await handlers.detail(c.get("principal"), c.req.param("id"))),
  );
  app.post("/api/v1/content-recovery/:id/native", async (c) =>
    c.json(
      await handlers.recordNative(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/content-recovery/:id/barrier", async (c) =>
    c.json(
      await handlers.recordBarrier(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/content-recovery/:id/admit-repair", async (c) =>
    c.json(
      await handlers.admitRepair(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/content-recovery/:id/complete", async (c) =>
    c.json(
      await handlers.complete(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/content-recovery/:id/fail", async (c) =>
    c.json(
      await handlers.fail(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/content-recovery/:id/admit-restore", async (c) =>
    c.json(
      await handlers.admitRestore(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/content-recovery/:id/restored", async (c) =>
    c.json(
      await handlers.restored(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
}
