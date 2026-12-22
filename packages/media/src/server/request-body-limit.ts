import type { MiddlewareHandler } from "hono";
import { bodyLimit } from "hono/body-limit";
import { PLEX_HISTORICAL_VIEW_MAX_BYTES } from "#shared/household/plex-history.ts";

/** Caption bytes have a separate bounded upload envelope; other commands retain their existing limit. */
export const mediaRequestBodyLimit: MiddlewareHandler = async (c, next) => {
  if (c.req.method === "POST" && c.req.path === "/events/plex") return next();
  const upload =
    c.req.method === "POST" && c.req.path === "/api/v1/admin/subtitles";
  return bodyLimit({
    maxSize:
      c.req.method === "POST" &&
      c.req.path === "/api/v1/admin/playback/plex-history/import"
        ? PLEX_HISTORICAL_VIEW_MAX_BYTES
        : upload
          ? 12 * 1024 * 1024
          : 64 * 1024,
    onError: (context) =>
      context.json(
        {
          error: {
            code: "request_too_large",
            message: "Request exceeds this endpoint's size limit",
          },
        },
        413,
      ),
  })(c, next);
};
