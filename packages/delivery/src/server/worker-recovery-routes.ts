import type { Hono } from "hono";
import {
  CompleteWorkerRecoverySchema,
  FailWorkerRecoverySchema,
  RequestWorkerRecoverySchema,
} from "#shared/contract.ts";
import type { Principal } from "#shared/contract.ts";
import type { Delivery } from "#infrastructure/delivery.ts";
import {
  observeWorkerRecovery,
  type WorkerRecoveryReaders,
} from "#infrastructure/worker-pool/recovery-observation.ts";

import { SubmittedWorkflowSchema } from "./handlers/execution-handlers.ts";

export function createWorkerRecoveryHandlers(
  delivery: Delivery,
  readers?: WorkerRecoveryReaders,
) {
  return {
    async request(
      principal: Principal,
      deploymentId: string,
      readBody: () => Promise<unknown>,
    ) {
      return await delivery.requestWorkerRecovery(
        deploymentId,
        RequestWorkerRecoverySchema.parse(await readBody()),
        principal,
      );
    },
    pending(principal: Principal) {
      return delivery.pendingWorkerRecovery(principal);
    },
    observation(principal: Principal, id: string) {
      return observeWorkerRecovery(delivery, id, principal, readers);
    },
    detail(principal: Principal, id: string) {
      return delivery.workerRecovery(id, principal);
    },
    async submitted(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      const input = SubmittedWorkflowSchema.parse(await readBody());
      return await delivery.submittedWorkerRecovery(
        id,
        input.workflowId,
        principal,
      );
    },
    async complete(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      return await delivery.completeWorkerRecovery(
        id,
        CompleteWorkerRecoverySchema.parse(await readBody()),
        principal,
      );
    },
    async fail(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      const input = FailWorkerRecoverySchema.parse(await readBody());
      return await delivery.failWorkerRecovery(id, input.message, principal);
    },
  };
}
export type WorkerRecoveryHandlers = ReturnType<
  typeof createWorkerRecoveryHandlers
>;

export function registerWorkerRecoveryRoutes<
  E extends { Variables: { principal: Principal; requestId: string } },
>(app: Hono<E>, handlers: WorkerRecoveryHandlers) {
  app.post("/api/v1/deployments/:id/worker-recovery", async (c) =>
    c.json(
      await handlers.request(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
      201,
    ),
  );
  app.get("/api/v1/worker-recovery/pending", async (c) =>
    c.json(await handlers.pending(c.get("principal"))),
  );
  app.get("/api/v1/worker-recovery/:id/observation", async (c) =>
    c.json(await handlers.observation(c.get("principal"), c.req.param("id"))),
  );
  app.get("/api/v1/worker-recovery/:id", async (c) =>
    c.json(await handlers.detail(c.get("principal"), c.req.param("id"))),
  );
  app.post("/api/v1/worker-recovery/:id/submitted", async (c) =>
    c.json(
      await handlers.submitted(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/worker-recovery/:id/complete", async (c) =>
    c.json(
      await handlers.complete(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/worker-recovery/:id/fail", async (c) =>
    c.json(
      await handlers.fail(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
}
