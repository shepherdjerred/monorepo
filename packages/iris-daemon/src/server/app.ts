import path from "node:path";
import { trpcServer } from "@hono/trpc-server";
import type { StreamEvent } from "@shepherdjerred/iris-protocol/events";
import { IRIS_SANDBOX_WORKER_SOURCE } from "@shepherdjerred/iris-ui/worker-source";
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { getIrisBuildInfo } from "#src/config/build-info.ts";
import {
  MAX_USER_UPLOAD_BYTES,
  baseMediaType,
  inferMediaTypeFromName,
  isAllowedUserUploadType,
  serveAttachmentWithRange,
  serveSandboxedHtmlPreview,
  uploadMediaType,
} from "#src/server/attachments.ts";
import { registerAvatarRoutes } from "#src/server/avatar-routes.ts";
import { registerBrowserRoutes } from "#src/server/browser-routes.ts";
import { registerFaviconRoutes } from "#src/server/proxy/favicon-routes.ts";
import { createIosRoutes } from "#src/server/ios-routes.ts";
import { registerLibraryRoutes } from "#src/server/library-routes.ts";
import { registerMapTileRoutes } from "#src/server/proxy/map-tile-routes.ts";
import type { IrisRouterContext } from "#src/server/router-helpers.ts";
import { createIrisRouter } from "#src/server/router.ts";
import { registerScratchRoutes } from "#src/server/scratch-routes.ts";
import { registerTranscribeRoutes } from "#src/server/transcribe-routes.ts";

function isTransientSseEvent(evt: StreamEvent): boolean {
  return (
    evt.type === "tool_live_chunk" ||
    evt.type === "steer_queued" ||
    evt.type === "steer_cancelled"
  );
}

function buildMainCspHeader(kvmEmbedUrl: string): string {
  let frameSrc = "frame-src 'self'";
  if (kvmEmbedUrl !== "") {
    try {
      const origin = new URL(kvmEmbedUrl).origin;
      frameSrc = `frame-src 'self' ${origin}`;
    } catch {
      // Keep strict default if URL is invalid.
    }
  }
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "worker-src 'self' blob:",
    "img-src 'self' data: blob:",
    "media-src 'self' blob:",
    frameSrc,
    "connect-src 'self'",
    "font-src 'self' data: https://fonts.gstatic.com",
    "object-src 'self'",
    "base-uri 'self'",
    "frame-ancestors 'none'",
  ].join("; ");
}

const SANDBOX_WORKER_CSP = [
  "default-src 'none'",
  "script-src 'self' 'unsafe-eval'",
  "connect-src 'none'",
].join("; ");

async function serveStaticFile(
  webDistDir: string,
  reqPath: string,
  cspHeader: string,
): Promise<Response | null> {
  const normalized = reqPath === "/" ? "/index.html" : reqPath;
  const resolved = path.resolve(webDistDir, `.${normalized}`);
  if (!resolved.startsWith(path.resolve(webDistDir))) {
    return null;
  }
  const file = Bun.file(resolved);
  if (await file.exists()) {
    if (normalized === "/iris-sw.js") {
      return new Response(file, {
        headers: {
          "Content-Type": "application/javascript; charset=utf-8",
          "Service-Worker-Allowed": "/",
          "Cache-Control": "no-cache, no-store, must-revalidate",
        },
      });
    }
    const isHashedAsset = normalized.startsWith("/assets/");
    return new Response(file, {
      headers: {
        "Content-Security-Policy": cspHeader,
        "Cache-Control": isHashedAsset
          ? "public, max-age=31536000, immutable"
          : "no-cache, no-store, must-revalidate",
      },
    });
  }
  // Never serve index.html for missing JS/CSS/asset files (avoids MIME-type blank screen after deploy)
  if (normalized === "/iris-sw.js" || normalized.startsWith("/assets/")) {
    return new Response("Not found", { status: 404 });
  }
  const indexFile = Bun.file(path.join(webDistDir, "index.html"));
  if (await indexFile.exists()) {
    return new Response(indexFile, {
      headers: {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": cspHeader,
        "Cache-Control": "no-cache, no-store, must-revalidate",
      },
    });
  }
  return null;
}

function registerUploadRoutes(app: Hono, ctx: IrisRouterContext): void {
  app.post("/api/uploads", async (c) => {
    const sessionId = c.req.query("sessionId") ?? "";
    if (sessionId === "" || ctx.store.getSession(sessionId) === null) {
      return c.json({ error: "Session not found" }, 404);
    }
    const contentType = (c.req.header("Content-Type") ?? "").toLowerCase();
    let fileName: string;
    let mediaType: string;
    let bytes: Uint8Array;

    if (contentType.startsWith("multipart/form-data")) {
      const form = await c.req.formData();
      const entry = form.get("file");
      if (!(entry instanceof File)) {
        return c.json({ error: "Missing file field" }, 400);
      }
      fileName = entry.name || "attachment.bin";
      mediaType = uploadMediaType(entry);
      bytes = new Uint8Array(await entry.arrayBuffer());
    } else {
      fileName = c.req.header("X-Iris-Filename") ?? "attachment.bin";
      const rawType = baseMediaType(contentType);
      mediaType =
        rawType === ""
          ? baseMediaType(inferMediaTypeFromName(fileName))
          : rawType;
      bytes = new Uint8Array(await c.req.arrayBuffer());
    }

    if (!isAllowedUserUploadType(mediaType)) {
      return c.json({ error: `Unsupported media type: ${mediaType}` }, 415);
    }
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_USER_UPLOAD_BYTES) {
      return c.json({ error: "File must be between 1 byte and 50 MiB" }, 413);
    }

    const saved = await ctx.store.writeAttachment(sessionId, fileName, bytes);
    return c.json({
      blobRef: saved.blobRef,
      name: fileName,
      mediaType,
      sizeBytes: saved.sizeBytes,
    });
  });

  app.get("/api/attachments/:sessionId/:filename", async (c) => {
    const sessionId = c.req.param("sessionId");
    const filename = c.req.param("filename");
    if (ctx.store.getSession(sessionId) === null) {
      return c.json({ error: "Session not found" }, 404);
    }
    try {
      return await serveAttachmentWithRange(
        c.req.raw,
        ctx.store.resolveAttachmentPath(sessionId, `attachments/${filename}`),
        filename,
      );
    } catch {
      return c.json({ error: "Invalid attachment path" }, 400);
    }
  });

  app.get("/api/previews/:sessionId/:filename", async (c) => {
    const sessionId = c.req.param("sessionId");
    const filename = c.req.param("filename");
    if (ctx.store.getSession(sessionId) === null) {
      return c.json({ error: "Session not found" }, 404);
    }
    try {
      return await serveSandboxedHtmlPreview(
        ctx.store.resolveAttachmentPath(sessionId, `attachments/${filename}`),
        filename,
      );
    } catch {
      return c.json({ error: "Invalid preview path" }, 400);
    }
  });
}

export function createIrisApp(ctx: IrisRouterContext): Hono {
  const app = new Hono();
  const router = createIrisRouter();
  const cspHeader = buildMainCspHeader(ctx.config.kvmEmbedUrl);

  app.get("/healthz", (c) =>
    c.json({
      ok: true,
      service: "iris-daemon",
      host: ctx.config.hostName,
      fixtureMode: ctx.config.fixtureMode,
      sandbox: ctx.getSandboxState?.() ?? "unchecked",
      build: getIrisBuildInfo(),
    }),
  );

  app.use("*", async (c, next) => {
    if (c.req.path === "/healthz" || ctx.config.operatorLogins.length === 0) {
      await next();
      return;
    }
    const login = c.req.header("Tailscale-User-Login")?.trim().toLowerCase();
    if (login !== undefined && ctx.config.operatorLogins.includes(login)) {
      await next();
      return;
    }
    return c.json(
      { error: "Forbidden: Tailscale operator login required" },
      403,
    );
  });

  app.use(
    "/trpc/*",
    trpcServer({
      router,
      createContext: () => ctx,
    }),
  );

  registerAvatarRoutes(app, ctx.config.irisHome);
  registerFaviconRoutes(app, ctx.config.irisHome);
  registerMapTileRoutes(app, ctx.config.irisHome);

  app.get("/api/sandbox-worker.js", (c) => {
    c.header("Content-Type", "application/javascript; charset=utf-8");
    c.header("Content-Security-Policy", SANDBOX_WORKER_CSP);
    c.header("Cache-Control", "no-store");
    return c.body(IRIS_SANDBOX_WORKER_SOURCE);
  });

  registerUploadRoutes(app, ctx);
  app.route("/api/ios", createIosRoutes(ctx));
  registerTranscribeRoutes(app, ctx);
  registerBrowserRoutes(app, ctx);
  registerLibraryRoutes(app, ctx);
  registerScratchRoutes(app, ctx);

  app.get("/api/stream", (c) => {
    const sessionId = c.req.query("sessionId") ?? "";
    if (sessionId === "" || ctx.store.getSession(sessionId) === null) {
      return c.json({ error: "Session not found" }, 404);
    }

    const onlyActive = c.req.query("onlyActive") === "1";
    if (onlyActive && ctx.runner.getActiveStreamId(sessionId) === null) {
      return c.body(null, 204);
    }

    const headerSeq = Number(c.req.header("Last-Event-ID") ?? "0");
    const querySeq = Number(c.req.query("afterSeq") ?? "0");
    const afterSeq = Math.max(
      Number.isFinite(headerSeq) ? headerSeq : 0,
      Number.isFinite(querySeq) ? querySeq : 0,
    );

    c.header("Content-Type", "text/event-stream; charset=utf-8");
    c.header("Cache-Control", "no-cache, no-transform");
    c.header("Content-Encoding", "none");
    c.header("X-Accel-Buffering", "no");

    return streamSSE(c, async (stream) => {
      await new Promise<void>((resolve) => {
        const state = {
          closed: false,
          flushing: false,
          backlogReady: false,
          highestSent: afterSeq,
        };
        const queue: StreamEvent[] = [];

        const cleanup = () => {
          if (state.closed) return;
          state.closed = true;
          clearInterval(pingTimer);
          unsubscribe();
          resolve();
        };

        const isClosed = (): boolean => state.closed;

        const flushQueue = async () => {
          if (state.flushing || isClosed() || !state.backlogReady) return;
          state.flushing = true;
          try {
            while (queue.length > 0 && !isClosed()) {
              const evt = queue.shift();
              if (evt === undefined) continue;
              const transient = isTransientSseEvent(evt);
              if (!transient && evt.seq <= state.highestSent) {
                continue;
              }
              if (!transient) {
                state.highestSent = Math.max(state.highestSent, evt.seq);
              }
              await stream.writeSSE({
                id: String(evt.seq),
                event: evt.type,
                data: JSON.stringify(evt),
              });
            }
          } catch {
            cleanup();
          } finally {
            state.flushing = false;
            if (!isClosed() && queue.length > 0) {
              void flushQueue();
            }
          }
        };

        const sendPing = async () => {
          if (state.closed) return;
          try {
            await stream.write(": ping\n\n");
          } catch {
            cleanup();
          }
        };

        // Subscribe BEFORE reading backlog so live events emitted during disk
        // replay are buffered and flushed in strict sequence order with zero gap.
        const unsubscribe = ctx.store.subscribe(sessionId, (evt) => {
          if (state.closed) return;
          queue.push(evt);
          if (state.backlogReady) {
            void flushQueue();
          }
        });

        const pingTimer = setInterval(() => {
          void sendPing();
        }, 15_000);

        stream.onAbort(cleanup);

        const replayBacklog = async () => {
          try {
            const backlog = await ctx.store.readEventsAfter(
              sessionId,
              afterSeq,
            );
            for (const evt of backlog) {
              if (state.closed) return;
              if (evt.seq <= state.highestSent) continue;
              state.highestSent = Math.max(state.highestSent, evt.seq);
              await stream.writeSSE({
                id: String(evt.seq),
                event: evt.type,
                data: JSON.stringify(evt),
              });
            }
            if (state.closed) return;
            state.backlogReady = true;
            await flushQueue();
          } catch {
            cleanup();
          }
        };

        void replayBacklog();
      });
    });
  });

  app.get("*", async (c) => {
    const response = await serveStaticFile(
      ctx.config.webDistDir,
      c.req.path,
      cspHeader,
    );
    if (response !== null) return response;
    return c.text(
      "Iris daemon is running. Build iris-web into ~/.iris/app/web to serve the UI.",
      200,
    );
  });

  return app;
}
