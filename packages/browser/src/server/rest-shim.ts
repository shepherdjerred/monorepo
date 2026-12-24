import type { Hono } from "hono";
import { z } from "zod";
import {
  EvaluateInputSchema,
  OpenTabInputSchema,
  ProfileNameSchema,
  type ScopeName,
} from "#contract/schemas.ts";
import type { BrowserManager } from "#core/manager.ts";
import { BrowserIdpiBlockedError, BrowserNotFoundError } from "#core/types.ts";
import { BrowserPolicyError } from "#security/policy.ts";

export type ScopeResolver = (request: Request) => ScopeName | null;

const StartProfileRestBodySchema = z
  .object({
    headed: z.boolean().optional(),
    humanize: z.boolean().optional(),
    extensions: z.boolean().optional(),
  })
  .default({});

const EvaluateRestBodySchema = z.object({
  expression: z.string().min(1),
});

function mapErrorStatus(error: unknown): {
  status: 400 | 403 | 404 | 500;
  message: string;
} {
  if (error instanceof BrowserPolicyError) {
    return {
      status: error.code === "FORBIDDEN" ? 403 : 400,
      message: error.message,
    };
  }
  if (error instanceof BrowserIdpiBlockedError) {
    return { status: 403, message: error.message };
  }
  if (error instanceof BrowserNotFoundError) {
    return { status: 404, message: error.message };
  }
  if (error instanceof z.ZodError) {
    return { status: 400, message: error.message };
  }
  return {
    status: 500,
    message: error instanceof Error ? error.message : String(error),
  };
}

/**
 * Minimal REST shim for non-TypeScript in-cluster callers (notably Bazarr's
 * Python `subhd.py` provider) plus local daemon status inspection.
 */
export function mountRestShim(
  app: Hono,
  manager: BrowserManager,
  resolveScope: ScopeResolver,
): void {
  app.get("/status", async (c) => {
    const scope = resolveScope(c.req.raw);
    if (scope === null) return c.json({ error: "unauthorized" }, 401);
    try {
      return c.json(await manager.status(scope));
    } catch (error) {
      const mapped = mapErrorStatus(error);
      return c.json({ error: mapped.message }, mapped.status);
    }
  });

  app.get("/v1/profiles", async (c) => {
    const scope = resolveScope(c.req.raw);
    if (scope === null) return c.json({ error: "unauthorized" }, 401);
    try {
      return c.json(await manager.listProfiles(scope));
    } catch (error) {
      const mapped = mapErrorStatus(error);
      return c.json({ error: mapped.message }, mapped.status);
    }
  });

  app.post("/v1/profiles", async (c) => {
    const scope = resolveScope(c.req.raw);
    if (scope === null) return c.json({ error: "unauthorized" }, 401);
    try {
      const body = z
        .object({ name: ProfileNameSchema })
        .parse(await c.req.json());
      return c.json(await manager.createProfile(scope, body.name));
    } catch (error) {
      const mapped = mapErrorStatus(error);
      return c.json({ error: mapped.message }, mapped.status);
    }
  });

  app.post("/v1/profiles/:name/start", async (c) => {
    const scope = resolveScope(c.req.raw);
    if (scope === null) return c.json({ error: "unauthorized" }, 401);
    try {
      let rawJson: unknown = {};
      try {
        rawJson = await c.req.json();
      } catch {
        rawJson = {};
      }
      const parsedBody = StartProfileRestBodySchema.parse(rawJson);
      const session = await manager.startProfile(scope, {
        name: ProfileNameSchema.parse(c.req.param("name")),
        headed: parsedBody.headed === true,
        humanize: parsedBody.humanize !== false,
        extensions: parsedBody.extensions !== false,
      });
      return c.json(session);
    } catch (error) {
      const mapped = mapErrorStatus(error);
      return c.json({ error: mapped.message }, mapped.status);
    }
  });

  app.post("/v1/tabs/open", async (c) => {
    const scope = resolveScope(c.req.raw);
    if (scope === null) return c.json({ error: "unauthorized" }, 401);
    try {
      const parsed = OpenTabInputSchema.parse(await c.req.json());
      return c.json(await manager.openTab(scope, parsed));
    } catch (error) {
      const mapped = mapErrorStatus(error);
      return c.json({ error: mapped.message }, mapped.status);
    }
  });

  app.post("/v1/tabs/:tabId/evaluate", async (c) => {
    const scope = resolveScope(c.req.raw);
    if (scope === null) return c.json({ error: "unauthorized" }, 401);
    try {
      const raw = EvaluateRestBodySchema.parse(await c.req.json());
      const parsed = EvaluateInputSchema.parse({
        tabId: c.req.param("tabId"),
        expression: raw.expression,
      });
      return c.json(await manager.evaluate(scope, parsed));
    } catch (error) {
      const mapped = mapErrorStatus(error);
      return c.json({ error: mapped.message }, mapped.status);
    }
  });

  app.post("/v1/tabs/:tabId/close", async (c) => {
    const scope = resolveScope(c.req.raw);
    if (scope === null) return c.json({ error: "unauthorized" }, 401);
    try {
      const closed = await manager.closeTab(scope, c.req.param("tabId"));
      return c.json({ closed });
    } catch (error) {
      const mapped = mapErrorStatus(error);
      return c.json({ error: mapped.message }, mapped.status);
    }
  });
}
