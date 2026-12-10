import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { RecordTofuPlanSchema, type Principal } from "#shared/contract.ts";
import { DeliveryError } from "#domain/error.ts";
import { requireScope } from "#infrastructure/auth.ts";
import type { Delivery } from "#infrastructure/delivery.ts";
import type { ReleaseActions } from "./browser/release-actions.ts";

export function registerPlatformRoutes(
  app: Hono<{ Variables: { principal: Principal; requestId: string } }>,
  options: { delivery: Delivery; actions: ReleaseActions },
) {
  const { delivery, actions } = options;
  app.post("/api/v1/platform/deployments", async (c) =>
    c.json(
      await actions.requestPlatformDeployment(c.get("principal"), () =>
        c.req.json(),
      ),
      201,
    ),
  );
  app.post(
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
    async (c) => {
      requireScope(c.get("principal"), "execute");
      const input = RecordTofuPlanSchema.parse(await c.req.json());
      return c.json(
        await delivery.recordTofuPlan(input, c.get("principal")),
        201,
      );
    },
  );
  app.post("/api/v1/deployments/:id/plan-approval", async (c) =>
    c.json(
      await actions.approvePlan(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.get("/api/v1/platform/plans/:id", async (c) =>
    c.json(await delivery.tofuPlan(c.req.param("id"), c.get("principal"))),
  );
}
