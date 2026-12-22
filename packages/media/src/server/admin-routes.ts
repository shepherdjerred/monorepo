import type { Hono } from "hono";
import { z } from "zod";
import type { MediaActor } from "#application/auth.ts";
import type { PrismaAdminApplication } from "#infrastructure/admin-service.ts";
import {
  AdminProviderIdSchema,
  SaveProviderSchema,
  ManualSubtitleSchema,
  SubtitleTargetListSchema,
} from "#shared/admin.ts";
import { IdempotencyKeySchema } from "#infrastructure/commands.ts";
import { SetRuntimeSchema } from "#shared/runtime/contract.ts";
import type { SystemAdministration } from "#infrastructure/system/service.ts";
import { registerSystemRoutes } from "./system-routes.ts";
import { parseInput, readJson } from "./validation.ts";

export type AdminApplication = Pick<
  PrismaAdminApplication,
  | "providers"
  | "saveProvider"
  | "subtitleTargets"
  | "uploadSubtitle"
  | "runtime"
  | "setRuntime"
>;

/** Register after the application's authenticated, CSRF-protected /api middleware. */
export function registerAdminRoutes(
  app: Hono<{ Variables: { actor: MediaActor; requestId: string } }>,
  admin: AdminApplication,
  system?: SystemAdministration,
): void {
  registerSystemRoutes(app, system);
  app.get("/api/v1/admin/runtime", async (c) =>
    c.json(await admin.runtime(c.get("actor"))),
  );
  const updateRuntime = async (c: {
    get: (key: "actor") => MediaActor;
    req: { header: (name: string) => string | undefined; raw: Request };
    json: (data: unknown) => Response;
  }) =>
    c.json(
      await admin.setRuntime(
        c.get("actor"),
        parseInput(IdempotencyKeySchema, c.req.header("Idempotency-Key")),
        parseInput(SetRuntimeSchema, await readJson(c.req.raw)),
      ),
    );
  app.put("/api/v1/admin/runtime", updateRuntime);
  app.post("/api/v1/admin/runtime", updateRuntime);
  app.get("/api/v1/admin/providers", async (c) =>
    c.json(await admin.providers(c.get("actor"))),
  );
  app.put("/api/v1/admin/providers/:id", async (c) =>
    c.json(
      await admin.saveProvider(
        c.get("actor"),
        parseInput(IdempotencyKeySchema, c.req.header("Idempotency-Key")),
        parseInput(AdminProviderIdSchema, c.req.param("id")),
        parseInput(SaveProviderSchema, await readJson(c.req.raw)),
      ),
    ),
  );
  app.get("/api/v1/admin/subtitles/targets", async (c) =>
    c.json(
      SubtitleTargetListSchema.parse(
        await admin.subtitleTargets(
          c.get("actor"),
          parseInput(z.string().max(200), c.req.query("q") ?? ""),
        ),
      ),
    ),
  );
  app.post("/api/v1/admin/subtitles", async (c) =>
    c.json(
      await admin.uploadSubtitle(
        c.get("actor"),
        parseInput(IdempotencyKeySchema, c.req.header("Idempotency-Key")),
        parseInput(ManualSubtitleSchema, await readJson(c.req.raw)),
      ),
      202,
    ),
  );
}
