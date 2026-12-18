import { z } from "zod";
import type { Hono } from "hono";
import { DeliveryError } from "#domain/error.ts";
import { requireScope } from "#infrastructure/auth.ts";
import {
  bindImageRefreshJob,
  cancelUnboundImageRefresh,
  createImageRefreshIntent,
  readImageRefreshIntent,
} from "#infrastructure/image-refresh/image-refresh-intents.ts";
import type {
  ImageRefreshIntentInput,
  ImageRefreshJobReceipt,
} from "#infrastructure/image-refresh/image-refresh-intents.ts";
import type { Delivery } from "#infrastructure/delivery.ts";
import type { Principal } from "#shared/contract.ts";

const Id = z.uuid();
const Input = z
  .object({
    requestId: Id,
    sourceRevision: z.string().regex(/^[a-f0-9]{40}$/u),
    sourceCiUrl: z.url(),
    serviceId: z.string().regex(/^[a-z0-9][a-z0-9-]*$/u),
  })
  .strict();
const Receipt = z
  .object({
    namespace: z.literal("delivery-image-refresh-jobs"),
    name: z.string().min(1),
    uid: z.string().min(1),
    specFingerprint: z.string().regex(/^[a-f0-9]{64}$/u),
    requestId: Id,
  })
  .strict();

type Intent = Awaited<ReturnType<typeof readImageRefreshIntent>>;
export type ImageRefreshRouteDependencies = {
  sourcePolicy?: "head" | "verified-ancestor";
  verifySource: (input: ImageRefreshIntentInput) => Promise<void>;
  freeze: (input: ImageRefreshIntentInput) => Promise<unknown>;
  verifyJob: (intent: Intent, receipt: ImageRefreshJobReceipt) => Promise<void>;
  settle?: (intentId: string, principal: Principal) => Promise<Intent>;
  recoverTerminal?: (intentId: string, principal: Principal) => Promise<Intent>;
  services?: (sourceRevision: string) => Promise<string[]>;
};
function view(intent: Intent) {
  const {
    requestedBy: _requestedBy,
    createdAt: _createdAt,
    updatedAt: _updatedAt,
    ...result
  } = intent;
  return result;
}
function executor(principal: Principal) {
  requireScope(principal, "execute");
  if (principal.kind !== "machine")
    throw new DeliveryError(
      "FORBIDDEN",
      "Image refresh requires a machine executor",
    );
}

export function createImageRefreshHandlers(
  delivery: Delivery,
  dependencies: ImageRefreshRouteDependencies | undefined,
  ready: (() => boolean | Promise<boolean>) | undefined,
) {
  return {
    async readiness(principal: Principal) {
      requireScope(principal, "read");
      const isReady = dependencies !== undefined && (await ready?.()) === true;
      return {
        ready: isReady,
        ...(isReady && dependencies.sourcePolicy !== undefined
          ? { sourcePolicy: dependencies.sourcePolicy }
          : {}),
      };
    },
    async services(principal: Principal, rawRevision: unknown) {
      requireScope(principal, "read");
      if (dependencies?.services === undefined)
        throw new DeliveryError(
          "PAUSED",
          "Image refresh service discovery is unavailable",
        );
      const revision = z
        .string()
        .regex(/^[a-f0-9]{40}$/u)
        .parse(rawRevision);
      return { services: await dependencies.services(revision) };
    },
    async createIntent(principal: Principal, readBody: () => Promise<unknown>) {
      executor(principal);
      if (dependencies === undefined)
        throw new DeliveryError(
          "PAUSED",
          "Image refresh admission is unavailable",
        );
      const input = Input.parse(await readBody());
      return view(
        await createImageRefreshIntent(
          delivery.database,
          input,
          principal.id,
          dependencies.verifySource,
          dependencies.freeze,
        ),
      );
    },
    async activeIntent(principal: Principal) {
      executor(principal);
      const active = await delivery.database.imageRefreshIntent.findFirst({
        where: { state: { in: ["requested", "bound"] } },
      });
      if (active !== null && active.requestedBy !== principal.id)
        throw new DeliveryError(
          "FORBIDDEN",
          "Active image refresh belongs to another executor",
        );
      return active === null ? null : view(active);
    },
    async intent(principal: Principal, id: string) {
      requireScope(principal, "read");
      return view(
        await readImageRefreshIntent(delivery.database, Id.parse(id)),
      );
    },
    async bindJob(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      executor(principal);
      if (dependencies === undefined)
        throw new DeliveryError(
          "PAUSED",
          "Image refresh admission is unavailable",
        );
      return view(
        await bindImageRefreshJob(
          delivery.database,
          Id.parse(id),
          Receipt.parse(await readBody()),
          principal.id,
          dependencies.verifyJob,
        ),
      );
    },
    async cancelIntent(principal: Principal, id: string) {
      executor(principal);
      return view(
        await cancelUnboundImageRefresh(
          delivery.database,
          Id.parse(id),
          principal.id,
        ),
      );
    },
    async settleIntent(principal: Principal, id: string) {
      executor(principal);
      if (dependencies?.settle === undefined)
        throw new DeliveryError(
          "PAUSED",
          "Image refresh settlement is unavailable",
        );
      return view(await dependencies.settle(Id.parse(id), principal));
    },
    async recoverTerminalIntent(principal: Principal, id: string) {
      executor(principal);
      if (dependencies?.recoverTerminal === undefined)
        throw new DeliveryError(
          "PAUSED",
          "Image refresh terminal recovery is unavailable",
        );
      return view(await dependencies.recoverTerminal(Id.parse(id), principal));
    },
  };
}
export type ImageRefreshHandlers = ReturnType<
  typeof createImageRefreshHandlers
>;

export function registerImageRefreshRoutes(
  app: Hono<{ Variables: { principal: Principal; requestId: string } }>,
  handlers: ImageRefreshHandlers,
) {
  app.get("/api/v1/image-refresh/readiness", async (c) =>
    c.json(await handlers.readiness(c.get("principal"))),
  );
  app.get("/api/v1/image-refresh/services", async (c) =>
    c.json(
      await handlers.services(
        c.get("principal"),
        c.req.query("sourceRevision"),
      ),
    ),
  );
  app.post("/api/v1/image-refresh/intents", async (c) =>
    c.json(await handlers.createIntent(c.get("principal"), () => c.req.json())),
  );
  app.get("/api/v1/image-refresh/intents/active", async (c) =>
    c.json(await handlers.activeIntent(c.get("principal"))),
  );
  app.get("/api/v1/image-refresh/intents/:id", async (c) =>
    c.json(await handlers.intent(c.get("principal"), c.req.param("id"))),
  );
  app.post("/api/v1/image-refresh/intents/:id/bind-job", async (c) =>
    c.json(
      await handlers.bindJob(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  app.post("/api/v1/image-refresh/intents/:id/cancel", async (c) =>
    c.json(await handlers.cancelIntent(c.get("principal"), c.req.param("id"))),
  );
  app.post("/api/v1/image-refresh/intents/:id/settle", async (c) =>
    c.json(await handlers.settleIntent(c.get("principal"), c.req.param("id"))),
  );
  app.post("/api/v1/image-refresh/intents/:id/recover-terminal", async (c) =>
    c.json(
      await handlers.recoverTerminalIntent(
        c.get("principal"),
        c.req.param("id"),
      ),
    ),
  );
}
