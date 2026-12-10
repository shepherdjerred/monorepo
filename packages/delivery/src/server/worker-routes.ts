import type { Hono } from "hono";
import { RegisterWorkerVersionSchema } from "#shared/contract.ts";
import type { Principal } from "#shared/contract.ts";
import type { Delivery } from "#infrastructure/delivery.ts";
import { requireScope } from "#infrastructure/auth.ts";
import { required } from "#infrastructure/delivery-records.ts";
import type { ReleaseActions } from "./browser/release-actions.ts";

export function registerWorkerRoutes(
  app: Hono<{ Variables: { principal: Principal; requestId: string } }>,
  options: {
    delivery: Delivery;
    enabled: (environmentId: string) => Promise<void>;
    actions: ReleaseActions;
  },
) {
  const { delivery, enabled, actions } = options;
  app.get("/api/v1/environments/:id/workers", async (c) =>
    c.json(await delivery.workers(c.req.param("id"), c.get("principal"))),
  );
  app.post("/api/v1/workers", async (c) =>
    c.json(
      await delivery.registerWorker(
        RegisterWorkerVersionSchema.parse(await c.req.json()),
        c.get("principal"),
      ),
      201,
    ),
  );
  app.get("/api/v1/workers/retirement-candidates", async (c) =>
    c.json(await delivery.retirementCandidates(c.get("principal"))),
  );
  app.post("/api/v1/workers/:id/auto-retire", async (c) => {
    requireScope(c.get("principal"), "execute");
    const worker = required(
      await delivery.database.workerVersion.findUnique({
        where: { id: c.req.param("id") },
      }),
      "Worker version",
    );
    await enabled(worker.environmentId);
    return c.json(
      await delivery.autoRetireWorker(
        worker.id,
        await c.req.json(),
        c.get("principal"),
      ),
      201,
    );
  });
  app.post("/api/v1/workers/:id/retire", async (c) =>
    c.json(
      await actions.retireWorker(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
      201,
    ),
  );
}
