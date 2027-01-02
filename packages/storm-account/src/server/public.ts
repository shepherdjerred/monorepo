import { reportServerError } from "@shepherdjerred/errors-config/server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import { deleteCookie, getCookie } from "hono/cookie";
import { HTTPException } from "hono/http-exception";
import { secureHeaders } from "hono/secure-headers";
import { SESSION_COOKIE, SESSION_OPTIONS, nowSeconds } from "./auth.ts";
import type { ChangeQueue } from "./change-queue.ts";
import { addClientFiles, clientPage } from "./site/client-files.ts";
import { themedShell } from "./site/shell.ts";
import { currentShell, type Shell } from "./pages.ts";
import { addCodeRoutes } from "./codes/routes.ts";
import type { Codes } from "./codes/codes.ts";
import { addSubmitOnce } from "./oauth/pages.ts";
import { addOAuthRoutes } from "./oauth/routes.ts";
import { addLoginRoutes } from "./login.ts";
import type { Forum } from "./trips/forum.ts";
import { addForumEndedRoute } from "./trips/forum-ended.ts";
import { attachRequestMetrics, type StormAccountMetrics } from "./metrics.ts";
import {
  Connections,
  holderOf,
  type ConnectionOptions,
} from "./connections.ts";
import {
  accountRouter,
  connectedAccountRouter,
  forumAccountRouter,
  isUnexpected,
} from "./rpc.ts";

export type PublicOptions = {
  queue: ChangeQueue;
  loginKey: Uint8Array;
  origin: string;
  clientRoot: string;
  enabled: () => Promise<boolean>;
  /** Whether people get the redesigned site. */
  redesigned: () => Promise<boolean>;
  connections: ConnectionOptions;
  /** Lets the forum sign people in with their Storm account, once set. */
  forumClientSecret?: string;
  /** Shared with the internal listener, where the game asks for them. */
  codes: Codes;
  now?: () => number;
  metrics?: StormAccountMetrics;
};

const CONNECT_RESULTS = new Set([
  "confirm",
  "start",
  "expired",
  "wrong",
  "different",
  "forum",
  "forum-removal",
  "forum-name",
]);
const LOGIN_RESULTS = new Set(["expired", "cancelled", "failed", "busy"]);

/**
 * The connected accounts page, for a result that belongs there: of a change,
 * or of a trip to Discord while one is under way.
 */
function accountsAddress(c: Context, connections: Connections): string | null {
  const connect = c.req.query("connect");
  if (connect !== undefined && CONNECT_RESULTS.has(connect))
    return `/accounts?connect=${connect}`;
  const login = c.req.query("login");
  return login !== undefined &&
    LOGIN_RESULTS.has(login) &&
    connections.isChanging(c)
    ? `/accounts?login=${login}`
    : null;
}

/** The page's HTML, with the ways to sign in that it may offer. */
function withWays(page: string, discord: boolean, forum?: Forum): string {
  const ways = [
    "minecraft",
    ...(discord ? ["discord"] : []),
    ...(forum === undefined ? [] : ["forum"]),
  ].join(" ");
  const signOut =
    forum === undefined ? "" : ` data-forum-sign-out="${forum.endSessionsUrl}"`;
  return page.replace("<html ", `<html data-connections="${ways}"${signOut} `);
}

export function publicApp(options: PublicOptions) {
  const app = new Hono();
  const {
    queue,
    loginKey,
    origin,
    clientRoot,
    enabled,
    redesigned,
    codes,
    now = nowSeconds,
    metrics,
  } = options;
  const { report = reportServerError } = options.connections;
  const connections = new Connections(options.connections, {
    store: queue.store,
    linkKey: loginKey,
    now,
  });
  if (metrics !== undefined) {
    attachRequestMetrics(app, metrics, "public");
  }
  const { forum } = options.connections;
  if (forum !== undefined)
    // Registered first, so it runs last. Browsers hold the redirect that answers a
    // form to this rule too, so this page's form must also reach the forum.
    app.use("/oauth/authorize", async (c, next) => {
      await next();
      const policy = c.res.headers.get("Content-Security-Policy") ?? "";
      c.header(
        "Content-Security-Policy",
        policy.replace(
          "form-action 'self'",
          `form-action 'self' ${forum.site.origin}`,
        ),
      );
    });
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
    if (error instanceof HTTPException) {
      // Below 500 the request was at fault, for example for being too large.
      if (error.status >= 500) report(error);
      return error.getResponse();
    }
    report(error);
    console.error("Storm Account public request failed");
    return c.text("Storm Account could not complete this request.", 500);
  });

  /** The frame of the pages without a script, in the look people have now. */
  const shellFor = async (c: Context): Promise<Shell | null> => {
    const themed = await redesigned();
    const connected = await connections.enabled();
    const built = await clientPage(
      clientRoot,
      themed ? "page.html" : "index.html",
    );
    if (built === null) return null;
    return themed
      ? themedShell(built, {
          cookie: c.req.header("Cookie") ?? "",
          now: new Date(now() * 1000),
          connected,
        })
      : currentShell(built);
  };

  const shared = {
    store: queue.store,
    origin,
    now,
    shellFor,
    sessionOf: async (c: Context) =>
      connections.sessionOf(c, await connections.switches()),
  };
  addLoginRoutes(app, { ...shared, loginKey });
  addCodeRoutes(app, { ...shared, codes, connections });
  connections.addRoutes(app);
  const forumOn = async () => {
    const switches = await connections.switches();
    return switches.forum;
  };
  addForumEndedRoute(app, { ...shared, forum: forum?.site, enabled: forumOn });
  if (forum !== undefined && options.forumClientSecret !== undefined) {
    addOAuthRoutes(app, {
      ...shared,
      forum: forum.site,
      connections,
      clientSecret: options.forumClientSecret,
      enabled: forumOn,
      ...(metrics === undefined
        ? {}
        : {
            countLink: (outcome) => {
              metrics.forumLinksTotal.inc({ outcome });
            },
          }),
    });
    addSubmitOnce(app);
  }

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
    const switches = await connections.switches();
    const session = connections.sessionOf(c, switches);
    return fetchRequestHandler({
      endpoint: "/api/trpc",
      req: c.req.raw,
      router: switches.forum
        ? forumAccountRouter
        : switches.connected
          ? connectedAccountRouter
          : accountRouter,
      onError: ({ error }) => {
        if (!isUnexpected(error)) return;
        report(error.cause);
        console.error("Storm Account request failed");
      },
      createContext: ({ resHeaders }) => {
        // Hono drops the header set above from a response it did not build.
        resHeaders.set("Cache-Control", "no-store");
        return {
          playerId: queue.store.playerForSession(session, now()),
          queue,
          connections,
          exchange: {
            cookies: { ...holderOf(c), session },
            headers: resHeaders,
          },
        };
      },
    });
  });

  /** The page learns from its HTML which ways to sign in it may offer. */
  const redesignedPage = async (c: Context, connected: boolean) => {
    const page = await clientPage(clientRoot, "next.html");
    if (page === null) return c.text("Settings build unavailable", 503);
    if (!connected) return c.html(page);
    const site = (await forumOn()) ? forum?.site : undefined;
    return c.html(withWays(page, connections.hasDiscord, site));
  };
  app.get("/", (c) => c.redirect("/settings"));
  app.get("/settings", async (c) => {
    if (!(await redesigned())) {
      const page = await clientPage(clientRoot, "index.html");
      return page === null
        ? c.text("Settings build unavailable", 503)
        : c.html(page);
    }
    const connected = await connections.enabled();
    const accounts = connected ? accountsAddress(c, connections) : null;
    return accounts === null
      ? redesignedPage(c, connected)
      : c.redirect(accounts, 303);
  });
  app.get("/accounts", async (c) =>
    (await redesigned()) && (await connections.enabled())
      ? redesignedPage(c, true)
      : c.notFound(),
  );
  // Where the forum sends members who want their forum user off an account.
  app.get("/accounts/forum/remove", async (c) =>
    (await redesigned()) && (await forumOn())
      ? c.redirect("/accounts?connect=forum-removal", 303)
      : c.notFound(),
  );
  addClientFiles(app, clientRoot);
  return app;
}
