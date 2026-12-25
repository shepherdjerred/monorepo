import type { Hono } from "hono";
import { z } from "zod";
import {
  CreateSessionInputSchema,
  ProfileNameSchema,
} from "#contract/schemas.ts";
import type { BrowserManager } from "#core/manager.ts";
import {
  readOptionalJson,
  type ScopeResolver,
  withScope,
} from "./rest-shim-helpers.ts";
import { mountTabRestShim } from "./rest-shim-tabs.ts";

const StartProfileRestBodySchema = z
  .object({
    headed: z.boolean().optional(),
    humanize: z.boolean().optional(),
    extensions: z.boolean().optional(),
    viewport: z
      .object({
        width: z.number().int().min(320).max(4096),
        height: z.number().int().min(240).max(4096),
      })
      .optional(),
  })
  .default({});

/**
 * Typed REST API (`/v1/*`) for non-tRPC in-cluster callers (Bazarr Python
 * `subhd.py`, Streambot, Media, Temporal promotion) and local status checks.
 */
export function mountRestShim(
  app: Hono,
  manager: BrowserManager,
  resolveScope: ScopeResolver,
): void {
  app.get("/status", (c) =>
    withScope(c, resolveScope, async (scope) =>
      c.json(await manager.status(scope)),
    ),
  );

  app.get("/v1/profiles", (c) =>
    withScope(c, resolveScope, async (scope) =>
      c.json(await manager.listProfiles(scope)),
    ),
  );

  app.post("/v1/profiles", (c) =>
    withScope(c, resolveScope, async (scope) => {
      const body = z
        .object({
          name: ProfileNameSchema,
          /** Refuse a profile that already exists instead of returning it. */
          exclusive: z.boolean().default(false),
        })
        .parse(await c.req.json());
      return c.json(
        await manager.profiles.create(scope, body.name, body.exclusive),
      );
    }),
  );

  app.get("/v1/profiles/:name", (c) =>
    withScope(c, resolveScope, async (scope) =>
      c.json(await manager.profiles.read(scope, c.req.param("name"))),
    ),
  );

  app.delete("/v1/profiles/:name", (c) =>
    withScope(c, resolveScope, async (scope) =>
      c.json(
        await manager.profiles.deleteTemporary(scope, c.req.param("name")),
      ),
    ),
  );

  app.post("/v1/profiles/:name/start", (c) =>
    withScope(c, resolveScope, async (scope) => {
      const parsedBody = StartProfileRestBodySchema.parse(
        await readOptionalJson(c.req.raw),
      );
      const session = await manager.startProfile(scope, {
        name: ProfileNameSchema.parse(c.req.param("name")),
        headed: parsedBody.headed === true,
        humanize: parsedBody.humanize !== false,
        extensions: parsedBody.extensions !== false,
        ...(parsedBody.viewport === undefined
          ? {}
          : { viewport: parsedBody.viewport }),
      });
      return c.json(session);
    }),
  );

  app.post("/v1/profiles/:name/stop", (c) =>
    withScope(c, resolveScope, async (scope) => {
      const stopped = await manager.stopProfile(
        scope,
        ProfileNameSchema.parse(c.req.param("name")),
      );
      return c.json({ stopped });
    }),
  );

  app.post("/v1/sessions", (c) =>
    withScope(c, resolveScope, async (scope) => {
      const input = CreateSessionInputSchema.parse(
        await readOptionalJson(c.req.raw),
      );
      return c.json(await manager.createSession(scope, input));
    }),
  );

  app.get("/v1/sessions/:sessionId", (c) =>
    withScope(c, resolveScope, (scope) =>
      Promise.resolve(
        c.json(manager.readSession(scope, c.req.param("sessionId"))),
      ),
    ),
  );

  app.delete("/v1/sessions/:sessionId", (c) =>
    withScope(c, resolveScope, async (scope) => {
      const revoked = await manager.revokeSession(
        scope,
        c.req.param("sessionId"),
      );
      return c.json({ revoked });
    }),
  );

  app.get("/v1/sessions/:sessionId/tabs", (c) =>
    withScope(c, resolveScope, async (scope) =>
      c.json(
        await manager.listTabs(scope, { sessionId: c.req.param("sessionId") }),
      ),
    ),
  );

  mountTabRestShim(app, manager, resolveScope);
}
