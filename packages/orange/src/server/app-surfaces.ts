import path from "node:path";
import {
  reportRejectedMachine,
  type ErrorContext,
} from "@shepherdjerred/errors-config/server";
import type { TRPCError } from "@trpc/server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { getHTTPStatusCodeFromError } from "@trpc/server/http";
import { Hono, type Context } from "hono";
import type {
  Bootstrap,
  HnBehaviorConfig,
  ResolvedRuntimeSecrets,
} from "@shepherdjerred/orange/config.ts";
import {
  buildContentSecurityPolicy,
  computeInlineScriptHashes,
  contentTypeForPath,
  resolveSafeStaticPath,
} from "./app-security.ts";
import type { Categorizer } from "./categorizer/service.ts";
import type { OrangeServerAnalytics } from "./analytics.ts";
import { timingSafeTokenEquals } from "./crypto.ts";
import type { HnProxy } from "./hn-proxy/types.ts";
import type { HnUpstream } from "./hn-upstream/types.ts";
import type { HnMetrics } from "./metrics.ts";
import type { HnStore } from "./store-types.ts";
import type { createHnTrpcRouters } from "./trpc/router.ts";

const IMMUTABLE_CACHE = "public, max-age=31536000, immutable";
const SHORT_CACHE = "public, max-age=3600";

type ReportError = (error: unknown, context?: ErrorContext) => void;

type RouteRenderer = (input: {
  readonly url: string;
  readonly queries: readonly {
    readonly path: string;
    readonly input: Readonly<Record<string, string | number>>;
    readonly data: unknown;
  }[];
  readonly renderedAt: number;
  readonly timeZone?: string | undefined;
}) => Promise<string>;

export type CreateHnAppsDeps = {
  readonly store: HnStore;
  readonly upstream: HnUpstream;
  readonly proxy: HnProxy;
  readonly behavior: HnBehaviorConfig;
  readonly categorizer: Categorizer;
  readonly secrets: ResolvedRuntimeSecrets;
  readonly publicOrigin: string;
  readonly environment: Bootstrap["ENVIRONMENT"];
  readonly clientDistDir: string;
  readonly metrics?: HnMetrics | undefined;
  readonly analytics?: OrangeServerAnalytics | undefined;
  readonly renderRoute?: RouteRenderer | undefined;
  readonly reportError?: ReportError | undefined;
};

/** Prepares the app's HTML for one request. */
type PageRenderer = (
  c: Context,
  html: string,
) => Promise<{
  readonly html: string;
  readonly cacheControl: string;
  readonly vary?: string | undefined;
  readonly cookies: readonly string[];
}>;

export type HnApps = {
  readonly publicApp: Hono;
  readonly internalApp: Hono;
  readonly metricsApp: Hono;
  readonly metrics: HnMetrics;
};

export function recordSurfaceMetrics(
  metrics: HnMetrics,
  info: {
    readonly surface: "public" | "internal";
    readonly route: string;
    readonly method: string;
    readonly status: number;
    readonly startMs: number;
  },
): void {
  const durationSec = (performance.now() - info.startMs) / 1000;
  metrics.httpRequestsTotal.inc({
    surface: info.surface,
    route: info.route,
    method: info.method,
    status: String(info.status),
  });
  metrics.httpDurationSeconds.observe(
    { surface: info.surface, route: info.route, method: info.method },
    durationSec,
  );
}

export function logSurfaceError(
  reportError: ReportError | undefined,
  info: {
    readonly surface: "public" | "internal";
    readonly method: string;
    readonly reqPath: string;
    readonly error: unknown;
  },
): void {
  reportError?.(info.error, {
    service: "orange",
    surface: info.surface,
    method: info.method,
    route: info.reqPath,
  });
  console.error(
    JSON.stringify({
      level: "error",
      service: "orange",
      surface: info.surface,
      method: info.method,
      path: info.reqPath,
      error:
        info.error instanceof Error ? info.error.message : String(info.error),
    }),
  );
}

/** Reports a procedure that failed (5xx); a refusal (4xx) is an answer. */
export function logProcedureFailure(
  reportError: ReportError | undefined,
  surface: "public" | "internal",
) {
  return (failure: {
    readonly error: TRPCError;
    readonly path: string | undefined;
    readonly type: string;
  }): void => {
    const { error, path: procedure } = failure;
    if (getHTTPStatusCodeFromError(error) < 500) return;
    const internal = error.code === "INTERNAL_SERVER_ERROR";
    reportError?.(internal ? (error.cause ?? error) : error, {
      service: "orange",
      surface,
      route: `trpc/${procedure ?? ""}`,
      operation: failure.type,
    });
    console.error(
      JSON.stringify({
        level: "error",
        service: "orange",
        surface,
        message: internal ? "trpc_internal_error" : "trpc_upstream_error",
        path: procedure,
        error: error.message,
      }),
    );
  };
}

async function tryServeStaticFile(
  resolvedDistDir: string,
  requestPath: string,
  cacheControl: string,
): Promise<Response | null> {
  const resolved = resolveSafeStaticPath(resolvedDistDir, requestPath);
  if (resolved === null) return null;
  const file = Bun.file(resolved);
  if (!(await file.exists())) return null;
  return new Response(file, {
    status: 200,
    headers: {
      "Content-Type": contentTypeForPath(resolved, file.type),
      "Cache-Control": cacheControl,
    },
  });
}

export function mountStaticAndSpaRoutes(
  app: Hono,
  resolvedDistDir: string,
  options: {
    readonly environment: Bootstrap["ENVIRONMENT"];
    readonly renderPage: PageRenderer;
  },
): void {
  const indexHtmlPath = path.join(resolvedDistDir, "index.html");

  app.get("/assets/*", async (c) => {
    const asset = await tryServeStaticFile(
      resolvedDistDir,
      c.req.path,
      IMMUTABLE_CACHE,
    );
    return asset ?? c.notFound();
  });
  app.all("/assets/*", (c) => c.notFound());

  app.get("*", async (c) => {
    const pathname = c.req.path;
    if (pathname !== "/" && pathname !== "/index.html") {
      const staticFile = await tryServeStaticFile(
        resolvedDistDir,
        pathname,
        SHORT_CACHE,
      );
      if (staticFile !== null) return staticFile;
    }

    const indexFile = Bun.file(indexHtmlPath);
    if (!(await indexFile.exists())) return c.notFound();
    const html = await indexFile.text();
    const hashes = computeInlineScriptHashes(html);
    c.header(
      "Content-Security-Policy",
      buildContentSecurityPolicy(hashes, options.environment),
    );
    const page = await options.renderPage(c, html);
    c.header("Cache-Control", page.cacheControl);
    if (page.vary !== undefined) c.header("Vary", page.vary);
    for (const cookie of page.cookies) {
      c.header("Set-Cookie", cookie, { append: true });
    }
    return c.html(page.html, 200);
  });
}

function isAuthorizedMachineRequest(
  c: Context,
  expectedToken: string,
): boolean {
  const header = c.req.header("authorization");
  if (header === undefined || !header.startsWith("Bearer ")) return false;
  const presented = header.slice("Bearer ".length).trim();
  if (presented.length === 0) return false;
  return timingSafeTokenEquals(presented, expectedToken);
}

export function createInternalApp(
  deps: CreateHnAppsDeps,
  internalRouter: ReturnType<typeof createHnTrpcRouters>["internalRouter"],
  metrics: HnMetrics,
): Hono {
  const app = new Hono();

  app.onError((error, c) => {
    logSurfaceError(deps.reportError, {
      surface: "internal",
      method: c.req.method,
      reqPath: c.req.path,
      error,
    });
    return c.json({ error: "Internal server error" }, 500);
  });

  app.use("*", async (c, next) => {
    const startMs = performance.now();
    await next();
    const route = c.req.path === "/healthz" ? "healthz" : "internal_trpc";
    recordSurfaceMetrics(metrics, {
      surface: "internal",
      route,
      method: c.req.method,
      status: c.res.status,
      startMs,
    });
  });

  app.get("/healthz", (c) => c.text("ok", 200));

  const handleInternalTrpc = async (c: Context) => {
    if (!isAuthorizedMachineRequest(c, deps.secrets.machineToken)) {
      reportRejectedMachine({ operation: "internal-auth", service: "orange" });
      return c.json({ error: "Unauthorized" }, 401);
    }
    return fetchRequestHandler({
      endpoint: "/internal/trpc",
      req: c.req.raw,
      router: internalRouter,
      createContext: () => ({}),
      onError: logProcedureFailure(deps.reportError, "internal"),
    });
  };

  app.all("/internal/trpc", handleInternalTrpc);
  app.all("/internal/trpc/*", handleInternalTrpc);

  return app;
}

export function createMetricsApp(
  deps: CreateHnAppsDeps,
  metrics: HnMetrics,
): Hono {
  const app = new Hono();
  app.get("/healthz", (c) => c.text("ok", 200));
  app.get("/metrics", async (c) => {
    metrics.proxyCircuitOpen.set(deps.proxy.isCircuitOpen() ? 1 : 0);
    return c.body(await metrics.register.metrics(), 200, {
      "Content-Type": metrics.register.contentType,
      "Cache-Control": "no-store",
    });
  });
  return app;
}
