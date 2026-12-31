import type { Hono } from "hono";
import {
  RequestControlPlaneUpgradeSchema,
  type Principal,
} from "#shared/contract.ts";
import type { Delivery } from "#infrastructure/delivery.ts";

export function createControlPlaneHandler(
  delivery: Delivery,
  enabled: (id: string) => Promise<void>,
) {
  return async (
    principal: Principal,
    environmentId: string,
    readBody: () => Promise<unknown>,
  ) => {
    await enabled(environmentId);
    return await delivery.requestControlPlaneUpgrade(
      environmentId,
      RequestControlPlaneUpgradeSchema.parse(await readBody()),
      principal,
    );
  };
}
export type ControlPlaneHandler = ReturnType<typeof createControlPlaneHandler>;

export function registerControlPlaneRoutes<
  E extends { Variables: { principal: Principal; requestId: string } },
>(app: Hono<E>, requestUpgrade: ControlPlaneHandler) {
  app.post("/api/v1/environments/:id/control-plane", async (c) =>
    c.json(
      await requestUpgrade(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
      201,
    ),
  );
}
