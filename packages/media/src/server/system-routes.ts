import type { Hono } from "hono";
import type { MediaActor } from "#application/auth.ts";
import { requireOwner } from "#application/errors.ts";
import type { SystemAdministration } from "#infrastructure/system/service.ts";
import { UpdateStaleLibraryRulesSchema } from "#shared/system/contract.ts";
import { parseInput, readJson } from "./validation.ts";

/** Register after the application's authenticated, CSRF-protected /api middleware. */
export function registerSystemRoutes(
  app: Hono<{ Variables: { actor: MediaActor; requestId: string } }>,
  system: SystemAdministration | undefined,
): void {
  if (system === undefined) return;
  app.get("/api/v1/manage/system", async (c) => {
    const actor = c.get("actor");
    requireOwner(actor);
    return c.json(await system.overview(actor));
  });
  app.put("/api/v1/manage/retention/policy", async (c) => {
    const actor = c.get("actor");
    requireOwner(actor);
    return c.json(
      await system.updateRetentionPolicy(
        actor,
        parseInput(UpdateStaleLibraryRulesSchema, await readJson(c.req.raw)),
      ),
    );
  });
}
