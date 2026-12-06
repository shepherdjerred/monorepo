import path from "node:path";
import { serveStatic } from "@hono/bun";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { Hono } from "hono";
import { loadAssetManifest, registerAssetRoutes } from "#server/assets.ts";
import {
  parseHotseatSeatHeader,
  resolveSessionFromRequest,
  serializeSessionCookie,
} from "#server/auth.ts";
import {
  createDefaultNotifier,
  type ScytheNotifier,
} from "#server/notifications.ts";
import type { ScytheRepository } from "#server/repo-types.ts";
import { appRouter, type TrpcContext } from "#server/router.ts";
import { registerGameSseRoute } from "#server/sse.ts";
import type { SessionInfo } from "#shared/contract.ts";

export type CreateScytheAppOptions = {
  readonly repo: ScytheRepository;
  readonly assetsDir?: string | undefined;
  readonly notifier?: ScytheNotifier | undefined;
  readonly sessionSecret?: string | undefined;
  readonly sseHeartbeatMs?: number | undefined;
  readonly serveClient?: boolean | undefined;
  readonly clientRoot?: string | undefined;
};

const defaultClientRoot = path.resolve(import.meta.dir, "../../dist/client");

function isHttpsRequest(req: Request): boolean {
  const forwardedProto = req.headers.get("x-forwarded-proto");
  return forwardedProto === null
    ? new URL(req.url).protocol === "https:"
    : forwardedProto.split(",")[0]?.trim() === "https";
}

export function createScytheApp(options: CreateScytheAppOptions): Hono {
  const app = new Hono();
  const notifier = options.notifier ?? createDefaultNotifier();

  app.get("/healthz", (c) => c.json({ status: "ok" }));

  registerAssetRoutes(app, { assetsDir: options.assetsDir });
  registerGameSseRoute(
    app,
    options.repo.sseHub,
    options.sseHeartbeatMs === undefined
      ? undefined
      : { heartbeatMs: options.sseHeartbeatMs },
  );

  app.all("/trpc/*", (c) =>
    fetchRequestHandler({
      endpoint: "/trpc",
      req: c.req.raw,
      router: appRouter,
      createContext: ({ req, resHeaders }): TrpcContext => {
        const { session, isNew } = resolveSessionFromRequest(
          req,
          options.sessionSecret,
        );
        const secure = isHttpsRequest(req);
        const setSessionCookie = (nextSession: SessionInfo) => {
          resHeaders.set(
            "Set-Cookie",
            serializeSessionCookie(nextSession, {
              ...(options.sessionSecret === undefined
                ? {}
                : { secret: options.sessionSecret }),
              secure,
            }),
          );
        };
        if (isNew) {
          setSessionCookie(session);
        }
        return {
          repo: options.repo,
          assetsDir: options.assetsDir,
          loadManifest: () => loadAssetManifest(options.assetsDir),
          notifier,
          session,
          hotseatSeatOverride: parseHotseatSeatHeader(req),
          setSessionCookie,
        };
      },
    }),
  );

  app.all("/api/*", (c) => c.json({ error: "Not found" }, 404));

  const shouldServeClient =
    options.serveClient ??
    (Bun.env["SCYTHE_SERVE_CLIENT"] === "1" ||
      Bun.env.NODE_ENV === "production");
  const clientRoot = options.clientRoot ?? defaultClientRoot;

  if (shouldServeClient) {
    app.use(
      "/assets/*",
      serveStatic({
        root: clientRoot,
        onFound: (_path, c) => {
          c.header("Cache-Control", "public, max-age=31536000, immutable");
        },
      }),
    );
    app.get(
      "*",
      serveStatic({
        root: clientRoot,
        path: "index.html",
        onFound: (_path, c) => {
          c.header("Cache-Control", "no-cache");
        },
      }),
    );
  }

  return app;
}
