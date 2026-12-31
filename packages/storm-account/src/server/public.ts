import path from "node:path";
import { reportServerError } from "@shepherdjerred/errors-config/server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { secureHeaders } from "hono/secure-headers";
import {
  SESSION_COOKIE,
  SESSION_OPTIONS,
  SESSION_TTL_SECONDS,
  nowSeconds,
  readLogin,
  sessionToken,
} from "./auth.ts";
import type { ChangeQueue } from "./change-queue.ts";
import { attachRequestMetrics, type StormAccountMetrics } from "./metrics.ts";
import { Connections, type ConnectionOptions } from "./connections.ts";
import { accountRouter, connectedAccountRouter } from "./rpc.ts";

export type PublicOptions = {
  queue: ChangeQueue;
  loginKey: Uint8Array;
  origin: string;
  clientRoot: string;
  enabled: () => Promise<boolean>;
  connections: ConnectionOptions;
  now?: () => number;
  metrics?: StormAccountMetrics;
};

export function publicApp(options: PublicOptions) {
  const app = new Hono();
  const {
    queue,
    loginKey,
    origin,
    clientRoot,
    enabled,
    now = nowSeconds,
    metrics,
  } = options;
  const connections = new Connections(options.connections, queue.store, now);
  if (metrics !== undefined) {
    attachRequestMetrics(app, metrics, "public");
  }
  app.use(
    "*",
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'", "https://t.sjer.red"],
        connectSrc: [
          "'self'",
          "https://logging.sjer.red",
          "https://t.sjer.red",
        ],
        imgSrc: ["'self'", "data:"],
        frameAncestors: ["'none'"],
        objectSrc: ["'none'"],
        baseUri: ["'none'"],
        formAction: ["'self'"],
      },
      // Not "no-referrer": browsers then send `Origin: null` with a form post,
      // which the sign-out origin check refuses. Other sites still get nothing.
      referrerPolicy: "same-origin",
    }),
  );
  app.use("*", async (c, next) => {
    c.header("Cache-Control", "no-store");
    c.header("X-Robots-Tag", "noindex, nofollow");
    await next();
  });
  app.get("/healthz", (c) => c.text("ok"));
  app.use("*", async (c, next) => {
    if (!(await enabled()))
      return c.text("Storm Account is temporarily unavailable.", 503);
    return next();
  });
  app.onError((error, c) => {
    reportServerError(error);
    console.error("Storm Account public request failed");
    return c.text("Storm Account could not complete this request.", 500);
  });

  app.get("/login", (c) => {
    if (c.req.header("Sec-Purpose")?.includes("prefetch") === true)
      return c.body(null, 204);
    const currentTime = now();
    const claims = readLogin(c.req.query("t"), loginKey, currentTime);
    const session = sessionToken();
    if (
      claims === null ||
      !queue.store.consume(
        {
          nonce: claims.nonce,
          issuedAt: claims.issuedAt,
          expiresAt: claims.expiresAt,
          identity: {
            kind: "minecraft",
            subject: claims.playerId.toLowerCase(),
          },
        },
        session,
        currentTime,
      )
    ) {
      return c.redirect("/settings?login=expired", 303);
    }
    setCookie(c, SESSION_COOKIE, session, {
      ...SESSION_OPTIONS,
      maxAge: SESSION_TTL_SECONDS.minecraft,
    });
    return c.redirect("/settings", 303);
  });

  connections.addRoutes(app);

  app.post("/logout", (c) => {
    if (c.req.header("Origin") !== origin) return c.text("Forbidden", 403);
    const token = getCookie(c, SESSION_COOKIE);
    if (token !== undefined) queue.store.signOut(token);
    deleteCookie(c, SESSION_COOKIE, SESSION_OPTIONS);
    return c.redirect("/settings", 303);
  });

  app.use("/api/trpc/*", bodyLimit({ maxSize: 16 * 1024 }));
  app.all("/api/trpc/*", async (c) => {
    if (c.req.method === "POST" && c.req.header("Origin") !== origin)
      return c.text("Forbidden", 403);
    return fetchRequestHandler({
      endpoint: "/api/trpc",
      req: c.req.raw,
      router: (await connections.enabled())
        ? connectedAccountRouter
        : accountRouter,
      createContext: ({ resHeaders }) => {
        // Hono drops the header set above from a response it did not build.
        resHeaders.set("Cache-Control", "no-store");
        return {
          playerId: queue.store.playerForSession(
            getCookie(c, SESSION_COOKIE),
            now(),
          ),
          queue,
          connections,
          headers: resHeaders,
        };
      },
    });
  });

  app.get("/", (c) => c.redirect("/settings"));
  app.get("/settings", async (c) => {
    const file = Bun.file(path.resolve(clientRoot, "index.html"));
    return (await file.exists())
      ? c.html(await file.text())
      : c.text("Settings build unavailable", 503);
  });
  app.get("/assets/:name", async (c) => {
    const name = c.req.param("name");
    if (name === "." || name === ".." || !/^[\w.-]+$/u.test(name))
      return c.notFound();
    const file = Bun.file(path.resolve(clientRoot, "assets", name));
    if (!(await file.exists())) return c.notFound();
    c.header("Cache-Control", "public, max-age=31536000, immutable");
    return c.body(file);
  });
  return app;
}
