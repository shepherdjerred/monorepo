import type { Hono } from "hono";
import { DeliveryError } from "#domain/error.ts";
import { requireScope } from "#infrastructure/auth.ts";
import type { Delivery } from "#infrastructure/delivery.ts";
import {
  RecoveryRequestSchema,
  type createRecoveryInspector,
} from "#infrastructure/recovery.ts";
import type { Principal } from "#shared/contract.ts";
import { AbandonRecoveryIntentSchema } from "#shared/model/route-contract.ts";

export function createRecoveryHandlers(
  delivery: Delivery,
  inspect: ReturnType<typeof createRecoveryInspector> | undefined,
) {
  return {
    async settle(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      requireScope(principal, "admin");
      const input = RecoveryRequestSchema.parse(await readBody());
      const intent = await delivery.recoveryIntent(id);
      if (intent.kind !== "argo")
        throw new DeliveryError(
          "INVALID",
          `A ${intent.kind} recovery intent is settled by its own independent reader`,
        );
      if (inspect === undefined)
        throw new DeliveryError(
          "PAUSED",
          "Independent recovery inspection is unavailable",
        );
      const settled = await inspect(
        await delivery.detail(intent.deploymentId),
        input,
      );
      return await delivery.settleArgoIntent(
        intent.id,
        input.reason,
        principal,
        settled,
      );
    },
    async listPending(principal: Principal, status: string | undefined) {
      requireScope(principal, "read");
      if (status !== "pending")
        throw new DeliveryError(
          "INVALID",
          "Recovery intents are listed by status=pending only",
        );
      return { intents: await delivery.pendingRecoveryIntents() };
    },
    async abandon(
      principal: Principal,
      id: string,
      readBody: () => Promise<unknown>,
    ) {
      const input = AbandonRecoveryIntentSchema.parse(await readBody());
      return await delivery.abandonRecoveryIntent(id, input.reason, principal);
    },
  };
}
export type RecoveryHandlers = ReturnType<typeof createRecoveryHandlers>;

/**
 * `POST /recovery-intents/:id/settle` (admin, 4.15): the independent
 * Application reader settles a pending `argo` intent. Every other kind is
 * settled by its own specialized reader; no route releases a lock directly.
 */
export function registerRecoveryRoute<
  E extends { Variables: { principal: Principal; requestId: string } },
>(app: Hono<E>, handlers: RecoveryHandlers) {
  app.post("/api/v1/recovery-intents/:id/settle", async (c) =>
    c.json(
      await handlers.settle(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
  /** `GET /recovery-intents?status=pending` (read): what still awaits settlement. */
  app.get("/api/v1/recovery-intents", async (c) =>
    c.json(
      await handlers.listPending(c.get("principal"), c.req.query("status")),
    ),
  );
  /**
   * `POST /recovery-intents/:id/abandon` (admin): closes a pending intent
   * whose deployment already ended without needing it. It releases nothing.
   */
  app.post("/api/v1/recovery-intents/:id/abandon", async (c) =>
    c.json(
      await handlers.abandon(c.get("principal"), c.req.param("id"), () =>
        c.req.json(),
      ),
    ),
  );
}
