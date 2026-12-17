import type { Hono } from "hono";
import { RegisterWorkerVersionSchema } from "#shared/contract.ts";
import type { Principal } from "#shared/contract.ts";
import type { Delivery } from "#infrastructure/delivery.ts";
import { requireScope } from "#infrastructure/auth.ts";
import { required } from "#infrastructure/delivery-records.ts";
import type { ReleaseActions } from "./browser/release-actions.ts";

export function createWorkerHandlers(options: {
  delivery: Delivery;
  enabled: (environmentId: string) => Promise<void>;
  actions: ReleaseActions;
}) {
  const { delivery, enabled, actions } = options;
  return {
    list(principal: Principal, environmentId: string) {
      return delivery.workers(environmentId, principal);
    },
    async register(principal: Principal, readBody: () => Promise<unknown>) {
      return await delivery.registerWorker(
        RegisterWorkerVersionSchema.parse(await readBody()),
        principal,
      );
    },
    retirementCandidates(principal: Principal) {
      return delivery.retirementCandidates(principal);
    },
    async autoRetire(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      requireScope(principal, "execute");
      const worker = required(
        await delivery.database.workerVersion.findUnique({ where: { id } }),
        "Worker version",
      );
      await enabled(worker.environmentId);
      return await delivery.autoRetireWorker(
        worker.id,
        await readBody(),
        principal,
      );
    },
    actions,
  };
}
export type WorkerHandlers = ReturnType<typeof createWorkerHandlers>;

export function registerWorkerRoutes(
  app: Hono<{ Variables: { principal: Principal; requestId: string } }>,
  handlers: WorkerHandlers,
) {
  app.get("/api/v1/environments/:id/workers", async (c) =>
    c.json(await handlers.list(c.get("principal"), c.req.param("id"))),
  );
  app.post("/api/v1/workers", async (c) =>
    c.json(
      await handlers.register(c.get("principal"), () => c.req.json()),
      201,
    ),
  );
  app.get("/api/v1/workers/retirement-candidates", async (c) =>
    c.json(await handlers.retirementCandidates(c.get("principal"))),
  );
  app.post("/api/v1/workers/:id/auto-retire", async (c) =>
    c.json(
      await handlers.autoRetire(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
      201,
    ),
  );
  app.post("/api/v1/workers/:id/retire", async (c) =>
    c.json(
      await handlers.actions.retireWorker(
        c.get("principal"),
        c.req.param("id"),
        () => c.req.json(),
      ),
      201,
    ),
  );
}
