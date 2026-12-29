import type { Hono } from "hono";
import {
  captureLiveTabScreenshot,
  type LiveBrowserClientFactory,
} from "#src/node/browser-live.ts";
import type { IrisRouterContext } from "#src/server/router-helpers.ts";

export type BrowserRouteContext = {
  readonly config: Pick<IrisRouterContext["config"], "fixtureMode">;
};

export type BrowserRoutesOptions = {
  readonly clientFactory?: LiveBrowserClientFactory | undefined;
};

export function registerBrowserRoutes(
  app: Hono,
  ctx: BrowserRouteContext,
  options?: BrowserRoutesOptions,
): void {
  app.get("/api/browser/tabs/:tabId/screenshot", async (c) => {
    const tabId = c.req.param("tabId");
    const format: "png" | "jpeg" =
      c.req.query("format") === "jpeg" ? "jpeg" : "png";
    const outcome = await captureLiveTabScreenshot({
      tabId,
      format,
      fixtureMode: ctx.config.fixtureMode,
      clientFactory: options?.clientFactory,
    });

    if (outcome.kind === "ok") {
      const body = new Uint8Array(outcome.bytes.byteLength);
      body.set(outcome.bytes);
      return new Response(body, {
        status: 200,
        headers: {
          "Content-Type": outcome.contentType,
          "X-Browser-Width": String(outcome.width),
          "X-Browser-Height": String(outcome.height),
          "Cache-Control": "no-store",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    c.header("Cache-Control", "no-store");
    if (outcome.kind === "locked") {
      return c.json({ ok: false, locked: true, error: outcome.reason }, 423);
    }
    if (outcome.kind === "not_found") {
      return c.json({ ok: false, error: outcome.reason }, 404);
    }
    return c.json({ ok: false, error: outcome.reason }, 503);
  });
}
