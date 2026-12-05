import { timingSafeEqual } from "node:crypto";
import path from "node:path";
import {
  createConsoleServer,
  LOOPBACK_PROXIES,
  tailscaleIdentity,
  type ConsoleServer,
} from "@shepherdjerred/console-server";
import type { Context } from "hono";
import {
  createAnalyticsMetrics,
  type AnalyticsMetrics,
} from "#infrastructure/metrics.ts";
import type { AnalyticsRepository } from "#infrastructure/repository.ts";
import {
  DEFAULT_ADMIN_PORT,
  MaintenanceRequestSchema,
  MaintenanceResultSchema,
  PinterestSyncPayloadSchema,
  PinterestSyncResultSchema,
} from "#shared/ingest-contract.ts";
import { appRouter } from "./router.ts";

export type AdminServerDeps = {
  readonly repo: AnalyticsRepository;
  readonly metrics?: AnalyticsMetrics | undefined;
  readonly internalToken?: string | undefined;
  readonly sqlExplorerEnabled?: (() => Promise<boolean>) | undefined;
  readonly clientRoot?: string | undefined;
  readonly port?: number | undefined;
  readonly hostname?: string | undefined;
  readonly onShutdown?: (() => Promise<void>) | undefined;
};

const DEFAULT_CLIENT_ROOT = path.resolve(import.meta.dir, "../../dist/client");

function verifyBearerToken(
  c: Context,
  expectedToken: string | undefined,
): { readonly ok: true } | { readonly ok: false; readonly response: Response } {
  if (expectedToken === undefined || expectedToken.trim().length === 0) {
    return {
      ok: false,
      response: c.json({ error: "internal_token_not_configured" }, 503),
    };
  }
  const authHeader = c.req.header("Authorization")?.trim();
  if (authHeader?.startsWith("Bearer ") !== true) {
    return { ok: false, response: c.json({ error: "unauthorized" }, 401) };
  }
  const provided = authHeader.slice("Bearer ".length).trim();
  const a = Buffer.from(provided);
  const b = Buffer.from(expectedToken);
  return a.byteLength === b.byteLength && timingSafeEqual(a, b)
    ? { ok: true }
    : { ok: false, response: c.json({ error: "unauthorized" }, 401) };
}

export function createAdminServer(deps: AdminServerDeps): ConsoleServer {
  const metrics = deps.metrics ?? createAnalyticsMetrics();
  const sqlExplorerEnabled =
    deps.sqlExplorerEnabled ?? (() => Promise.resolve(true));
  const staticDir = deps.clientRoot ?? DEFAULT_CLIENT_ROOT;

  return createConsoleServer({
    name: "analytics",
    port: deps.port ?? DEFAULT_ADMIN_PORT,
    ...(deps.hostname === undefined ? {} : { hostname: deps.hostname }),
    identity: [tailscaleIdentity({ trustedProxies: LOOPBACK_PROXIES })],
    metrics: {
      registry: metrics.register,
    },
    health: {
      ready: {
        database: () => deps.repo.ping(),
      },
    },
    trpc: {
      router: appRouter,
      createContext: (input) => ({
        ...input,
        repo: deps.repo,
        metrics,
        sqlExplorerEnabled,
      }),
    },
    staticDir,
    spaFallback: true,
    routes: (app) => {
      app.post("/api/v1/internal/pinterest-sync", async (c) => {
        const auth = verifyBearerToken(c, deps.internalToken);
        if (!auth.ok) return auth.response;

        let rawBody: unknown;
        try {
          rawBody = await c.req.json();
        } catch {
          return c.json({ error: "invalid_json" }, 400);
        }

        const parsed = PinterestSyncPayloadSchema.safeParse(rawBody);
        if (!parsed.success) {
          return c.json(
            {
              error: "validation_failed",
              issues: parsed.error.issues.map((i) => i.message),
            },
            400,
          );
        }

        const result = await deps.repo.upsertPinterestSync(parsed.data);
        metrics.pinterestSyncRowsTotal.inc(
          { kind: "entities" },
          result.entitiesUpserted,
        );
        metrics.pinterestSyncRowsTotal.inc(
          { kind: "metrics" },
          result.metricsUpserted,
        );
        return c.json(PinterestSyncResultSchema.parse(result), 200);
      });

      app.post("/api/v1/internal/maintenance", async (c) => {
        const auth = verifyBearerToken(c, deps.internalToken);
        if (!auth.ok) return auth.response;

        let rawBody: unknown = {};
        const text = await c.req.text();
        if (text.trim().length > 0) {
          try {
            rawBody = JSON.parse(text);
          } catch {
            return c.json({ error: "invalid_json" }, 400);
          }
        }

        const parsed = MaintenanceRequestSchema.safeParse(rawBody);
        if (!parsed.success) {
          return c.json(
            {
              error: "validation_failed",
              issues: parsed.error.issues.map((i) => i.message),
            },
            400,
          );
        }

        const partitionsCreated = await deps.repo.ensurePartitions(
          parsed.data.monthsAhead,
        );
        const partitionsDropped = await deps.repo.dropExpiredPartitions(
          parsed.data.retentionMonths,
        );
        const rollupsRefreshed = await deps.repo.refreshDailyRollups(
          parsed.data.rollupDays,
        );

        return c.json(
          MaintenanceResultSchema.parse({
            partitionsCreated,
            partitionsDropped,
            rollupsRefreshed,
          }),
          200,
        );
      });

      app.all("/api/*", (c) => c.json({ error: "not_found" }, 404));
    },
    ...(deps.onShutdown === undefined ? {} : { onShutdown: deps.onShutdown }),
  });
}
