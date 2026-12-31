import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { RecordTofuPlanSchema, type Principal } from "#shared/contract.ts";
import { DeliveryError } from "#domain/error.ts";
import { requireScope } from "#infrastructure/auth.ts";
import type { Delivery } from "#infrastructure/delivery.ts";
import type { ReleaseActions } from "./browser/release-actions.ts";

export function createPlatformHandlers(
  delivery: Delivery,
  actions: ReleaseActions,
) {
  return {
    actions,
    async recordPlan(principal: Principal, readBody: () => Promise<unknown>) {
      requireScope(principal, "execute");
      const input = RecordTofuPlanSchema.parse(await readBody());
      return await delivery.recordTofuPlan(input, principal);
    },
    plan(principal: Principal, id: string) {
      return delivery.tofuPlan(id, principal);
    },
  };
}
export type PlatformHandlers = ReturnType<typeof createPlatformHandlers>;

export function registerPlatformRoutes<
  E extends { Variables: { principal: Principal; requestId: string } },
>(app: Hono<E>, handlers: PlatformHandlers) {
  const { actions } = handlers;
  app.post("/api/v1/platform/deployments", async (c) =>
    c.json(
      await actions.requestPlatformDeployment(c.get("principal"), () =>
        c.req.json(),
      ),
      201,
    ),
  );
  app.use(
    "/api/v1/platform/plans",
    bodyLimit({
      maxSize: 16 * 1024 * 1024,
      onError: () => {
        throw new DeliveryError(
          "INVALID",
          "Encrypted saved plan record exceeds its 16 MiB limit",
        );
      },
    }),
  );
  app.post("/api/v1/platform/plans", async (c) =>
    c.json(
      await handlers.recordPlan(c.get("principal"), () => c.req.json()),
      201,
    ),
  );
  app.post("/api/v1/deployments/:id/plan-approval", async (c) =>
    c.json(
      await actions.approvePlan(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.get("/api/v1/platform/plans/:id", async (c) =>
    c.json(await handlers.plan(c.get("principal"), c.req.param("id"))),
  );
}
