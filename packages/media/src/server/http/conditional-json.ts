import type { Hono } from "hono";
import { etag } from "hono/etag";
import type { MediaActor } from "#application/auth.ts";

export function registerConditionalJsonCache(
  app: Hono<{ Variables: { actor: MediaActor; requestId: string } }>,
): void {
  const weakEtag = etag({ weak: true });
  for (const route of [
    "/api/v1/catalog/discover",
    "/api/v1/catalog/:kind/:id",
    "/api/v1/playback/statistics",
    "/api/v1/admin/quality-guide/formats",
  ]) {
    app.get(route, weakEtag, async (c, next) => {
      await next();
      if (!c.res.ok) return;
      c.header("Cache-Control", "private, no-cache");
      c.header("Vary", "Cookie");
    });
  }
}
