import path from "node:path";
import type { Context, Hono } from "hono";
import { convertHeicToJpeg, isHeicPath } from "#src/node/heic.ts";
import {
  serveAttachmentWithRange,
  serveSandboxedHtmlPreview,
} from "#src/server/attachments.ts";
import type { IrisRouterContext } from "#src/server/router-helpers.ts";
import {
  ScratchNotFoundError,
  ScratchPathError,
  resolveScratchFilePath,
} from "#src/store/scratch-files.ts";

function sanitizeFilename(name: string): string {
  const cleaned = path
    .basename(name)
    .replaceAll(/["\\\r\n]/gu, "_")
    .trim();
  return cleaned === "" ? "file" : cleaned;
}

async function serveSafeInlineSvg(
  filePath: string,
  filename: string,
): Promise<Response> {
  const file = Bun.file(filePath);
  if (!(await file.exists())) {
    return Response.json({ error: "File not found" }, { status: 404 });
  }
  return new Response(file, {
    status: 200,
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Content-Disposition": `inline; filename="${sanitizeFilename(filename)}"`,
      "Content-Length": String(file.size),
      "Content-Security-Policy":
        "default-src 'none'; style-src 'unsafe-inline'",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, max-age=300",
    },
  });
}

async function withResolvedScratchFile(
  c: Context,
  ctx: IrisRouterContext,
  sessionId: string,
  handler: (targetReal: string) => Promise<Response>,
): Promise<Response> {
  const relPath = c.req.query("path") ?? "";
  if (ctx.store.getSession(sessionId) === null) {
    return c.json({ error: "Session not found" }, 404);
  }
  try {
    const { targetReal } = await resolveScratchFilePath(
      ctx.store.getSessionScratchDir(sessionId),
      relPath,
    );
    return await handler(targetReal);
  } catch (error) {
    if (error instanceof ScratchPathError) {
      return c.json({ error: error.message }, 400);
    }
    if (error instanceof ScratchNotFoundError) {
      return c.json({ error: error.message }, 404);
    }
    throw error;
  }
}

export function registerScratchRoutes(app: Hono, ctx: IrisRouterContext): void {
  app.get("/api/scratch/:sessionId/raw", (c) =>
    withResolvedScratchFile(
      c,
      ctx,
      c.req.param("sessionId"),
      async (targetReal) => {
        const forceDownload = c.req.query("download") === "1";
        const fileName = path.basename(targetReal);
        if (!forceDownload && isHeicPath(targetReal)) {
          const jpegPath = await convertHeicToJpeg({
            irisHome: ctx.config.irisHome,
            filePath: targetReal,
          });
          if (jpegPath !== null) {
            return serveAttachmentWithRange(
              c.req.raw,
              jpegPath,
              `${path.parse(fileName).name}.jpg`,
            );
          }
        }
        if (!forceDownload && path.extname(fileName).toLowerCase() === ".svg") {
          return serveSafeInlineSvg(targetReal, fileName);
        }
        return serveAttachmentWithRange(c.req.raw, targetReal, fileName);
      },
    ),
  );

  app.get("/api/scratch/:sessionId/html-preview", (c) =>
    withResolvedScratchFile(c, ctx, c.req.param("sessionId"), (targetReal) =>
      serveSandboxedHtmlPreview(targetReal, path.basename(targetReal)),
    ),
  );
}
