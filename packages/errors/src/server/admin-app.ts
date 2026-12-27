import path from "node:path";
import {
  createConsoleServer,
  machineToken,
  tailscaleIdentity,
  type ConsoleEnv,
  type ConsoleServer,
  type IdentityScheme,
} from "@shepherdjerred/console-server";
import type { Hono } from "hono";
import type { IngestRateLimiter } from "#domain/rate-limit.ts";
import { parsePositiveIntId } from "#infrastructure/repository-helpers.ts";
import {
  createErrorsMetrics,
  type ErrorsMetrics,
} from "#infrastructure/telemetry.ts";
import type { AdminApiDeps } from "#server/admin-operations.ts";
import { registerAdminApiRoutes } from "#server/admin-routes.ts";
import {
  handleCheckInPost,
  handleEnvelopeOptions,
  handleEnvelopePost,
  resolveIngestRuntime,
  type ResolvedIngestRuntime,
} from "#server/ingest-app.ts";
import { ERRORS_WRITE_SCOPE, errorsRouter } from "#server/trpc-router.ts";

export type AdminAppDeps = AdminApiDeps & {
  readonly ingestEnabled?: (() => Promise<boolean>) | undefined;
  readonly rateLimiter?: IngestRateLimiter | undefined;
  readonly metrics?: ErrorsMetrics | undefined;
  readonly onOutboxQueued?: (() => void) | undefined;
  readonly clientRoot?: string | undefined;
  readonly port?: number | undefined;
  readonly hostname?: string | undefined;
  /** Runs after the listener drains (ingest listener, database, flags). */
  readonly onShutdown?: (() => Promise<void>) | undefined;
};

const DEFAULT_CLIENT_ROOT = path.resolve(import.meta.dir, "../../dist/client");
const DEFAULT_PORT = 7370;

/**
 * Errors has always taken the Tailscale identity headers from any peer: its
 * NetworkPolicy admits the admin port only from the Tailscale ingress
 * proxies, the Temporal infra worker and the probes, and that policy is the
 * trust boundary. The tRPC procedures keep the same rule as the REST routes.
 */
const ANY_PEER: readonly string[] = ["0.0.0.0/0", "::/0"];

function identitySchemes(token: string | undefined): IdentityScheme[] {
  const viewer = tailscaleIdentity({ trustedProxies: ANY_PEER });
  return token === undefined
    ? [viewer]
    : [
        machineToken({
          credentials: [
            { id: "errors-machine", token, scopes: [ERRORS_WRITE_SCOPE] },
          ],
        }),
        viewer,
      ];
}

/** Sentry SDKs that still post envelopes to the console port. */
function registerEnvelopeRoutes(
  app: Hono<ConsoleEnv>,
  ingestRuntime: ResolvedIngestRuntime,
): void {
  for (const envelopeRoute of [
    "/api/:projectId/envelope",
    "/api/:projectId/envelope/",
  ]) {
    app.options(envelopeRoute, (c) => handleEnvelopeOptions(c));
    app.post(envelopeRoute, (c) => handleEnvelopePost(c, ingestRuntime));
  }
  for (const checkInRoute of [
    "/api/:projectId/check-ins",
    "/api/:projectId/check-ins/",
  ]) {
    app.options(checkInRoute, (c) => handleEnvelopeOptions(c));
    app.post(checkInRoute, (c) => handleCheckInPost(c, ingestRuntime));
  }
}

/** Old Bugsink URLs from alert mail and bookmarks keep working. */
function registerLegacyRedirects(
  app: Hono<ConsoleEnv>,
  deps: AdminAppDeps,
): void {
  // /issues/issue/:uuid(/...) -> 301 /issues/:uuid
  app.get("/issues/issue/:uuid", (c) =>
    c.redirect(`/issues/${encodeURIComponent(c.req.param("uuid"))}`, 301),
  );
  app.get("/issues/issue/:uuid/*", (c) =>
    c.redirect(`/issues/${encodeURIComponent(c.req.param("uuid"))}`, 301),
  );

  // /issues/:projectId(/) -> 301 /projects/:slug; any other segment is an
  // issue page, left to the SPA fallback.
  for (const route of ["/issues/:segment", "/issues/:segment/"]) {
    app.get(route, async (c, next) => {
      const numericId = parsePositiveIntId(c.req.param("segment") ?? "");
      if (numericId === null) {
        await next();
        return;
      }
      const project = await deps.repo.getProjectAuth(numericId);
      const destination =
        project === null
          ? `/issues?project=${String(numericId)}`
          : `/projects/${project.slug}`;
      return new Response(null, {
        status: 301,
        headers: { Location: destination },
      });
    });
  }
}

/**
 * The console listener on the shared server kit: health, metrics, request
 * logs, tracing, identity, tRPC at `/trpc` and the client build, plus the
 * REST admin API, the envelope routes and the legacy Bugsink redirects.
 */
export function createAdminServer(deps: AdminAppDeps): ConsoleServer {
  const metrics = deps.metrics ?? createErrorsMetrics();
  const ingestRuntime = resolveIngestRuntime({
    repo: deps.repo,
    ingestEnabled: deps.ingestEnabled,
    rateLimiter: deps.rateLimiter,
    metrics,
    onOutboxQueued: deps.onOutboxQueued,
  });

  return createConsoleServer({
    name: "errors",
    port: deps.port ?? DEFAULT_PORT,
    ...(deps.hostname === undefined ? {} : { hostname: deps.hostname }),
    identity: identitySchemes(deps.machineToken),
    metrics: {
      registry: metrics.register,
      // A failed snapshot keeps the last gauges and flags them stale rather
      // than failing the scrape.
      collect: async () => {
        try {
          metrics.refreshFromSnapshot(await deps.repo.getMetricsSnapshot());
        } catch (error) {
          metrics.metricsSnapshotRefreshErrorsTotal.inc();
          metrics.metricsSnapshotStale.set(1);
          console.warn(
            JSON.stringify({
              message: "errors_metrics_snapshot_refresh_failed",
              error: error instanceof Error ? error.message : String(error),
            }),
          );
        }
      },
    },
    health: { ready: { database: async () => deps.repo.ping() } },
    trpc: {
      router: errorsRouter,
      createContext: (input) => ({ ...input, deps }),
    },
    staticDir: deps.clientRoot ?? DEFAULT_CLIENT_ROOT,
    routes: (app) => {
      registerEnvelopeRoutes(app, ingestRuntime);
      registerAdminApiRoutes(app, deps);
      app.all("/api/*", (c) => c.json({ error: "not_found" }, 404));
      registerLegacyRedirects(app, deps);
    },
    ...(deps.onShutdown === undefined ? {} : { onShutdown: deps.onShutdown }),
  });
}
