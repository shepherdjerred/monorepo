import type { Hono } from "hono";
import type { Principal } from "#shared/contract.ts";
import { OwnershipHandoverContextSchema } from "#shared/contract.ts";
import type { Delivery } from "#infrastructure/delivery.ts";
import type { RuntimeConfig } from "#infrastructure/config.ts";
import { requireScope } from "#infrastructure/auth.ts";
import { ownershipHandoverContext } from "#infrastructure/ownership/context.ts";
import { DeliveryError } from "#domain/error.ts";

export function createOwnershipHandler(options: {
  delivery: Delivery;
  config: RuntimeConfig;
  sourceRevision?: string;
}) {
  return async (principal: Principal) => {
    requireScope(principal, "admin");
    const writesEnabled = await options.config.writesEnabled();
    const context = await ownershipHandoverContext(
      options.delivery,
      options.sourceRevision ?? Bun.env["GIT_SHA"] ?? "unknown",
    );
    if (writesEnabled !== (await options.config.writesEnabled()))
      throw new DeliveryError(
        "PAUSED",
        "Write admission changed during handover observation",
      );
    return OwnershipHandoverContextSchema.parse({
      ...context,
      writesEnabled,
    });
  };
}
export type OwnershipHandler = ReturnType<typeof createOwnershipHandler>;

export function registerOwnershipRoute<
  E extends { Variables: { principal: Principal; requestId: string } },
>(app: Hono<E>, readHandoverContext: OwnershipHandler) {
  app.get("/api/v1/ownership-handover-context", async (c) =>
    c.json(await readHandoverContext(c.get("principal"))),
  );
}
