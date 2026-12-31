import type { Hono } from "hono";
import { z } from "zod";
import type { Principal } from "#shared/contract.ts";
import {
  DriftObservationSchema,
  MonitorObservationInputSchema,
  WatchingMonitorSchema,
} from "#shared/model/monitor-contract.ts";
import { RecoveryIntentRequestSchema } from "#shared/model/route-contract.ts";
import { requireScope } from "#infrastructure/auth.ts";
import type { Delivery } from "#infrastructure/delivery.ts";
import type { createRecoveryInspector } from "#infrastructure/recovery.ts";
import { TargetRemovedSchema } from "#infrastructure/execution/removal.ts";
import { environmentSelection } from "#infrastructure/selection/views.ts";
import type { ReleaseActions } from "./browser/release-actions.ts";

type AppEnv = { Variables: { principal: Principal; requestId: string } };

export type SelectionHandlerOptions = {
  delivery: Delivery;
  actions: ReleaseActions;
  writesEnabled: () => Promise<boolean>;
  inspectRecovery?: ReturnType<typeof createRecoveryInspector>;
};

export function createSelectionHandlers(options: SelectionHandlerOptions) {
  const { delivery, actions, writesEnabled, inspectRecovery } = options;
  return {
    async watchingMonitors(principal: Principal) {
      requireScope(principal, "execute");
      return z
        .array(WatchingMonitorSchema)
        .parse(await delivery.watchingMonitors());
    },
    async observeMonitor(
      principal: Principal,
      deploymentId: string,
      readBody: () => Promise<unknown>,
    ) {
      requireScope(principal, "execute");
      const { observation, policy } = await delivery.observeMonitor(
        deploymentId,
        MonitorObservationInputSchema.parse(await readBody()),
        principal,
      );
      // An automatic rollback is a new request: it waits for writes. The
      // alarmed acceptance itself is the obligation, so the dispatch tick's
      // reconcile (`restoreAlarmed`) requests it once writes resume (W2).
      if (
        policy === "automatic" &&
        observation.outcome === "alarmed" &&
        (await writesEnabled())
      )
        await delivery.requestMonitorRollback(
          observation.deploymentId,
          principal,
        );
      return observation;
    },
    async selfHealing(
      principal: Principal,
      query?: { includeProject?: boolean },
    ) {
      requireScope(principal, "execute");
      return { applications: await delivery.selfHealing(query) };
    },
    async recordDrift(
      principal: Principal,
      deploymentId: string,
      readBody: () => Promise<unknown>,
    ) {
      return await delivery.recordDrift(
        deploymentId,
        DriftObservationSchema.parse(await readBody()),
        principal,
      );
    },
    async pendingRemovals(principal: Principal) {
      requireScope(principal, "execute");
      return { removals: await delivery.pendingRemovals() };
    },
    async recordTargetRemoved(
      principal: Principal,
      environmentId: string,
      readBody: () => Promise<unknown>,
    ) {
      return await delivery.recordTargetRemoved(
        environmentId,
        TargetRemovedSchema.parse(await readBody()),
        principal,
      );
    },
    async createRecoveryIntent(
      principal: Principal,
      deploymentId: string,
      readBody: () => Promise<unknown>,
    ) {
      return await delivery.requestRecoveryIntent(
        deploymentId,
        RecoveryIntentRequestSchema.parse(await readBody()),
        principal,
        inspectRecovery,
      );
    },
    actions,
    delivery,
  };
}
export type SelectionHandlers = ReturnType<typeof createSelectionHandlers>;

/** Selections (4.9), rollback candidates (D9), removals (4.10) and recovery intents (4.15). */
export function registerSelectionRoutes<E extends AppEnv>(
  app: Hono<E>,
  handlers: SelectionHandlers,
) {
  const { delivery, actions } = handlers;
  app.get("/api/v1/monitors/watching", async (c) =>
    c.json(await handlers.watchingMonitors(c.get("principal"))),
  );
  app.post("/api/v1/deployments/:id/monitor/observations", async (c) =>
    c.json(
      await handlers.observeMonitor(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.get("/api/v1/environments/:id/monitor", async (c) => {
    requireScope(c.get("principal"), "read");
    return c.json(await delivery.monitorStatus(c.req.param("id")));
  });
  app.get("/api/v1/drift/self-healing", async (c) =>
    c.json(
      await handlers.selfHealing(c.get("principal"), {
        includeProject: c.req.query("includeProject") === "1",
      }),
    ),
  );
  app.post("/api/v1/deployments/:id/drift", async (c) =>
    c.json(
      await handlers.recordDrift(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.get("/api/v1/environments/:id/selection", async (c) => {
    requireScope(c.get("principal"), "read");
    return c.json(
      await environmentSelection(delivery.database, c.req.param("id")),
    );
  });
  app.get("/api/v1/environments/:id/rollback-candidates", async (c) =>
    c.json(
      await actions.rollbackCandidates(c.get("principal"), c.req.param("id")),
    ),
  );
  app.get("/api/v1/removals", async (c) =>
    c.json(await handlers.pendingRemovals(c.get("principal"))),
  );
  app.post("/api/v1/environments/:id/removed", async (c) =>
    c.json(
      await handlers.recordTargetRemoved(
        c.get("principal"),
        c.req.param("id"),
        () => c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/deployments/:id/recovery-intents", async (c) =>
    c.json(
      await handlers.createRecoveryIntent(
        c.get("principal"),
        c.req.param("id"),
        () => c.req.json(),
      ),
      201,
    ),
  );
  app.get("/api/v1/recovery-intents/:id", async (c) => {
    requireScope(c.get("principal"), "read");
    return c.json(await delivery.recoveryIntent(c.req.param("id")));
  });
}
