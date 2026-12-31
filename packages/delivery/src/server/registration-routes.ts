import type { Hono } from "hono";
import { z } from "zod";
import { DeliveryError } from "#domain/error.ts";
import {
  IdentifierSchema,
  PipelineDefinitionSchema,
  RegisterEnvironmentSchema,
  type Principal,
} from "#shared/contract.ts";
import {
  ReconcileMainCatalogRequestSchema,
  ReconcileMainCatalogResultSchema,
  RetireServiceRequestSchema,
} from "#shared/model/route-contract.ts";
import { requireScope } from "#infrastructure/auth.ts";
import type { Delivery } from "#infrastructure/delivery.ts";
import type { MainCatalogReader } from "#infrastructure/catalog/main-reader.ts";
import { reconcileSummary } from "#infrastructure/catalog/result.ts";
import { catalogState } from "#infrastructure/catalog/state.ts";

const RegisterPipelineSchema = z
  .object({ id: IdentifierSchema, definition: PipelineDefinitionSchema })
  .strict();

export function createRegistrationHandlers(
  delivery: Delivery,
  mainCatalogReader?: MainCatalogReader,
) {
  return {
    async registerPipeline(
      principal: Principal,
      readBody: () => Promise<unknown>,
    ) {
      requireScope(principal, "admin");
      const input = RegisterPipelineSchema.parse(await readBody());
      return await delivery.registerPipeline(
        input.id,
        input.definition,
        principal,
      );
    },
    async reconcileCatalog(
      principal: Principal,
      readBody: () => Promise<unknown>,
    ) {
      requireScope(principal, "admin");
      const body: unknown = await readBody();
      return reconcileSummary(await delivery.reconcileCatalog(body, principal));
    },
    async reconcileMainCatalog(
      principal: Principal,
      readBody: () => Promise<unknown>,
    ) {
      if (!principal.scopes.includes("admin"))
        requireScope(principal, "reconcile-catalog");
      const input = ReconcileMainCatalogRequestSchema.parse(await readBody());
      if (mainCatalogReader === undefined)
        throw new DeliveryError(
          "PAUSED",
          "Main catalog reconciliation is not configured",
        );
      const document = await mainCatalogReader(input);
      return ReconcileMainCatalogResultSchema.parse(
        await delivery.reconcileMainCatalog(
          { raw: document, pipeline: input },
          principal,
        ),
      );
    },
    async catalog(principal: Principal) {
      requireScope(principal, "read");
      return await catalogState(delivery.database);
    },
    async retireService(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      return await delivery.retireService(
        id,
        RetireServiceRequestSchema.parse(await readBody()),
        principal,
      );
    },
    async registerEnvironment(
      principal: Principal,
      readBody: () => Promise<unknown>,
    ) {
      requireScope(principal, "admin");
      return await delivery.registerEnvironment(
        RegisterEnvironmentSchema.parse(await readBody()),
        principal,
      );
    },
  };
}
export type RegistrationHandlers = ReturnType<
  typeof createRegistrationHandlers
>;

export function registerDefinitionRoutes<
  E extends { Variables: { principal: Principal; requestId: string } },
>(app: Hono<E>, handlers: RegistrationHandlers) {
  app.post("/api/v1/pipelines", async (c) =>
    c.json(
      await handlers.registerPipeline(c.get("principal"), () => c.req.json()),
      201,
    ),
  );
  app.post("/api/v1/catalog/reconcile", async (c) =>
    c.json(
      await handlers.reconcileCatalog(c.get("principal"), () => c.req.json()),
    ),
  );
  app.post("/api/v1/catalog/reconcile-main", async (c) =>
    c.json(
      await handlers.reconcileMainCatalog(c.get("principal"), () =>
        c.req.json(),
      ),
    ),
  );
  app.get("/api/v1/catalog", async (c) =>
    c.json(await handlers.catalog(c.get("principal"))),
  );
  app.post("/api/v1/services/:id/retire", async (c) =>
    c.json(
      await handlers.retireService(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/environments", async (c) =>
    c.json(
      await handlers.registerEnvironment(c.get("principal"), () =>
        c.req.json(),
      ),
      201,
    ),
  );
}
