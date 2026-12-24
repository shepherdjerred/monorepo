import { timingSafeEqual } from "node:crypto";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { Hono } from "hono";
import type { ScopeName } from "#contract/schemas.ts";
import type { BrowserManager } from "#core/manager.ts";
import { mountRestShim } from "./rest-shim.ts";
import type { ScopeResolver } from "./rest-shim-helpers.ts";
import { browserRouter } from "./trpc.ts";

export type TokenScopeMap = ReadonlyMap<string, ScopeName>;

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

export function createBearerScopeResolver(
  tokens: TokenScopeMap,
): ScopeResolver {
  return (request: Request): ScopeName | null => {
    const header = request.headers.get("authorization");
    if (header === null || !header.startsWith("Bearer ")) {
      return null;
    }
    const candidate = header.slice("Bearer ".length).trim();
    if (candidate.length === 0) return null;
    for (const [expected, scope] of tokens) {
      if (constantTimeEquals(candidate, expected)) {
        return scope;
      }
    }
    return null;
  };
}

/** A page that never reaches the awaited state is the site's doing, not a fault here. */
function isPageTimeout(error: Error): boolean {
  return error.name === "TimeoutError";
}

export function createBrowserApp(options: {
  readonly manager: BrowserManager;
  readonly resolveScope: ScopeResolver;
  /** Receives the original error behind every unexpected 5xx response. */
  readonly reportError?: (error: Error) => void;
}): Hono {
  const { manager, resolveScope, reportError } = options;
  const app = new Hono();

  const reportUnexpected = (error: Error): void => {
    if (!isPageTimeout(error)) reportError?.(error);
  };

  app.use("*", async (c, next) => {
    await next();
    if (c.error !== undefined && c.res.status >= 500) {
      reportUnexpected(c.error);
    }
  });

  app.get("/healthz", (c) => c.json({ ok: true, host: manager.host }));

  app.get("/readyz", async (c) => {
    const status = await manager.status("local");
    return c.json(
      {
        ok: status.chromiumPath !== null,
        chromiumVersion: status.chromiumVersion,
        sharedPoolRunning: status.sharedPoolRunning,
      },
      status.chromiumPath === null ? 503 : 200,
    );
  });

  app.get("/metrics", async (c) => {
    const status = await manager.status("local");
    const lines = [
      "# HELP browser_sessions_active Active browser sessions",
      "# TYPE browser_sessions_active gauge",
      `browser_sessions_active ${String(status.sessions.length)}`,
      "# HELP browser_tabs_open Open browser tabs",
      "# TYPE browser_tabs_open gauge",
      `browser_tabs_open ${String(status.tabs.length)}`,
      "# HELP browser_profiles_running Running persistent browser profiles",
      "# TYPE browser_profiles_running gauge",
      `browser_profiles_running ${String(status.profiles.filter((p) => p.running).length)}`,
      "# HELP browser_shared_pool_up Whether the shared ephemeral Chromium pool is running",
      "# TYPE browser_shared_pool_up gauge",
      `browser_shared_pool_up ${status.sharedPoolRunning ? "1" : "0"}`,
    ];
    return c.text(`${lines.join("\n")}\n`, 200, {
      "content-type": "text/plain; version=0.0.4; charset=utf-8",
    });
  });

  app.all("/trpc/*", async (c) => {
    const scope = resolveScope(c.req.raw);
    if (scope === null) {
      return c.json({ error: "unauthorized" }, 401);
    }
    return fetchRequestHandler({
      endpoint: "/trpc",
      req: c.req.raw,
      router: browserRouter,
      createContext: () => ({ manager, scope }),
      onError: ({ error }) => {
        if (error.code === "INTERNAL_SERVER_ERROR") {
          reportUnexpected(error.cause ?? error);
        }
      },
    });
  });

  mountRestShim(app, manager, resolveScope);

  return app;
}
