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

export function registerImageRefreshRoutes(
  app: Hono<{ Variables: { principal: Principal; requestId: string } }>,
  delivery: Delivery,
  dependencies: ImageRefreshRouteDependencies | undefined,
  ready: (() => boolean | Promise<boolean>) | undefined,
) {
  app.get("/api/v1/image-refresh/readiness", async (c) => {
    requireScope(c.get("principal"), "read");
    const isReady = dependencies !== undefined && (await ready?.()) === true;
    return c.json({
      ready: isReady,
      ...(isReady && dependencies.sourcePolicy !== undefined
        ? { sourcePolicy: dependencies.sourcePolicy }
        : {}),
    });
  });
  app.get("/api/v1/image-refresh/services", async (c) => {
    requireScope(c.get("principal"), "read");
    if (dependencies?.services === undefined)
      throw new DeliveryError(
        "PAUSED",
        "Image refresh service discovery is unavailable",
      );
    const revision = z
      .string()
      .regex(/^[a-f0-9]{40}$/u)
      .parse(c.req.query("sourceRevision"));
    return c.json({ services: await dependencies.services(revision) });
  });
  app.post("/api/v1/image-refresh/intents", async (c) => {
    const principal = c.get("principal");
    executor(principal);
    if (dependencies === undefined)
      throw new DeliveryError(
        "PAUSED",
        "Image refresh admission is unavailable",
      );
    const input = Input.parse(await c.req.json());
    return c.json(
      view(
        await createImageRefreshIntent(
          delivery.database,
          input,
          principal.id,
          dependencies.verifySource,
          dependencies.freeze,
        ),
      ),
    );
  });
  app.get("/api/v1/image-refresh/intents/active", async (c) => {
    const principal = c.get("principal");
    executor(principal);
    const active = await delivery.database.imageRefreshIntent.findFirst({
      where: { state: { in: ["requested", "bound"] } },
    });
    if (active !== null && active.requestedBy !== principal.id)
      throw new DeliveryError(
        "FORBIDDEN",
        "Active image refresh belongs to another executor",
      );
    return c.json(active === null ? null : view(active));
  });
  app.get("/api/v1/image-refresh/intents/:id", async (c) => {
    requireScope(c.get("principal"), "read");
    return c.json(
      view(
        await readImageRefreshIntent(
          delivery.database,
          Id.parse(c.req.param("id")),
        ),
      ),
    );
  });
  app.post("/api/v1/image-refresh/intents/:id/bind-job", async (c) => {
    const principal = c.get("principal");
    executor(principal);
    if (dependencies === undefined)
      throw new DeliveryError(
        "PAUSED",
        "Image refresh admission is unavailable",
      );
    return c.json(
      view(
        await bindImageRefreshJob(
          delivery.database,
          Id.parse(c.req.param("id")),
          Receipt.parse(await c.req.json()),
          principal.id,
          dependencies.verifyJob,
        ),
      ),
    );
  });
  app.post("/api/v1/image-refresh/intents/:id/cancel", async (c) => {
    const principal = c.get("principal");
    executor(principal);
    return c.json(
      view(
        await cancelUnboundImageRefresh(
          delivery.database,
          Id.parse(c.req.param("id")),
          principal.id,
        ),
      ),
    );
  });
  app.post("/api/v1/image-refresh/intents/:id/settle", async (c) => {
    const principal = c.get("principal");
    executor(principal);
    if (dependencies?.settle === undefined)
      throw new DeliveryError(
        "PAUSED",
        "Image refresh settlement is unavailable",
      );
    return c.json(
      view(await dependencies.settle(Id.parse(c.req.param("id")), principal)),
    );
  });
  app.post("/api/v1/image-refresh/intents/:id/recover-terminal", async (c) => {
    const principal = c.get("principal");
    executor(principal);
    if (dependencies?.recoverTerminal === undefined)
      throw new DeliveryError(
        "PAUSED",
        "Image refresh terminal recovery is unavailable",
      );
    return c.json(
      view(
        await dependencies.recoverTerminal(
          Id.parse(c.req.param("id")),
          principal,
        ),
      ),
    );
  });
}
