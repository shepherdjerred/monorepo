import type { Hono } from "hono";
import { getOrCreateAttachmentThumbnail } from "#src/node/thumbnails.ts";
import {
  baseMediaType,
  inferMediaTypeFromName,
} from "#src/server/attachments.ts";
import type { IrisRouterContext } from "#src/server/router-helpers.ts";

export function registerLibraryRoutes(app: Hono, ctx: IrisRouterContext): void {
  app.get("/api/thumbnails/:sessionId/:filename", async (c) => {
    const sessionId = c.req.param("sessionId");
    const filename = c.req.param("filename");
    if (ctx.store.getSession(sessionId) === null) {
      return c.json({ error: "Session not found" }, 404);
    }

    let filePath: string;
    try {
      filePath = ctx.store.resolveAttachmentPath(
        sessionId,
        `attachments/${filename}`,
      );
    } catch {
      return c.json({ error: "Invalid attachment path" }, 400);
    }

    const mediaType = baseMediaType(inferMediaTypeFromName(filename));
    const outcome = await getOrCreateAttachmentThumbnail({
      irisHome: ctx.config.irisHome,
      filePath,
      filename,
      mediaType,
    });

    if (outcome.ok) {
      return new Response(outcome.bytes, {
        status: 200,
        headers: {
          "Content-Type": outcome.contentType,
          "Content-Length": String(outcome.bytes.byteLength),
          "Cache-Control": "private, max-age=86400",
          "X-Content-Type-Options": "nosniff",
        },
      });
    }

    const status = outcome.code === "unsupported" ? 415 : 404;
    return c.json({ error: outcome.reason }, status);
  });
}
