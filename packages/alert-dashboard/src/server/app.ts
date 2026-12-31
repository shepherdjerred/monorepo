import { managedBooleanDefault } from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import {
  createConsoleServer,
  reportableTRPCError,
  type ConsoleEnv,
} from "@shepherdjerred/console-server";
import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { getHTTPStatusCodeFromError } from "@trpc/server/http";
import type { Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { matchedRoutes } from "hono/route";
import nodePath from "node:path";
import { serveStatic } from "@hono/bun";
import { z } from "zod";

import type { AlertService } from "#application/alert-service";
import type { DigestService } from "#application/ops-digest-service";
import type { OpsService } from "#application/ops-service";
import type { SeriesPort } from "#application/ports";
import type { ReportService } from "#application/reports/report-service";
import type { GrafanaDatasourceUids } from "#domain/ops-links";
import type { ChangeBus } from "#server/change-bus";
import { registerCoreRoutes } from "#server/core-routes";
import {
  createCiDashboardHandlers,
  registerCiDashboardRoutes,
  type CiDashboardOptions,
} from "#server/ci-dashboard-routes";
import {
  createInvestigateHandlers,
  registerInvestigateRoutes,
  type InvestigateOperatorVerifier,
  type LokiProxyPort,
} from "#server/investigate-routes";
import type { InvestigateTempoPort } from "./investigate/tempo.ts";
import type { Metrics } from "#server/metrics";
import { withSpan } from "#infrastructure/observability";
import { opsErrorResponse, registerOpsRoutes } from "#server/ops-routes";
import { reportRequestFailure } from "#server/platform/error-reports";
import { mountModules, type ServerModule } from "#server/platform/module";
import { registerReportRoutes } from "#server/report-routes";
import { registerSupportRoutes } from "#server/support-routes";
import {
  createSearchHandlers,
  registerSearchRoutes,
  type FederatedSearchUpstreams,
} from "#server/search-routes";
import { appRouter } from "#server/trpc";
import {
  createPromotionHandlers,
  registerPromotionRoutes,
  type PromotionFetch,
  type VerifyPromotionOperator,
} from "#server/promotion-routes";

type AppOptions = {
  service: AlertService;
  changes: ChangeBus;
  metrics: Metrics;
  webhookToken: string;
  ops: OpsService;
  digests: DigestService;
  reports: ReportService;
  opsIngestToken: string;
  supportToken?: string;
  ciDashboard?: CiDashboardOptions;
  /** The live grouping flag; the declared default applies when left out. */
  hubGraphsEnabled?: () => Promise<boolean>;
  renovateGroupingEnabled?: () => Promise<boolean>;
  promotionStatusUrl?: string;
  promotionFetch?: PromotionFetch;
  verifyHubOperator?: VerifyPromotionOperator;
  searchUpstreams?: FederatedSearchUpstreams;
  hiddenConsoles?: () => Promise<readonly string[]>;
  investigate?: {
    readonly series?: SeriesPort | undefined;
    readonly loki?: LokiProxyPort | undefined;
    readonly tempo?: InvestigateTempoPort | null | undefined;
    readonly grafanaUids?: GrafanaDatasourceUids | undefined;
    readonly verifyOperator?: InvestigateOperatorVerifier | undefined;
  };
  onWebhookIngested?: () => void;
  /** Modules mounted under `/api/<id>` beside the built-in core routes. */
  modules?: readonly ServerModule[];
  /** Override the built client asset root (defaults to `ALERT_DASHBOARD_CLIENT_ROOT` or `dist/client`). */
  clientRoot?: string;
};

function resolveClientRoot(override?: string): string {
  const configured = override ?? Bun.env["ALERT_DASHBOARD_CLIENT_ROOT"]?.trim();
  if (configured !== undefined && configured.length > 0) {
    return nodePath.resolve(configured);
  }
  return nodePath.resolve(import.meta.dir, "../../dist/client");
}
const TRPC_MAX_BYTES = 8 * 1024 * 1024;

function apiNotFound(context: Context): Response | Promise<Response> {
  return context.json({ error: "Not found" }, 404);
}

function resolveRouteLabel(c: Context): string {
  const matched = matchedRoutes(c)[c.req.routeIndex]?.path;
  return matched === undefined || matched === "*" || matched === "/*"
    ? "unmatched"
    : matched;
}

function registerStaticClient(
  app: Hono<ConsoleEnv>,
  clientRoot: string,
  experimentsEnabled: boolean,
): void {
  app.use("/assets/*", serveStatic({ root: clientRoot }));
  const serveClient = serveStatic({ root: clientRoot, path: "index.html" });
  app.get("*", async (context, next) => {
    const response = await serveClient(context, next);
    if (!experimentsEnabled || response?.ok !== true) return response;
    const html = new HTMLRewriter()
      .on("head", {
        element(head) {
          head.append('<meta name="hub-experiments" content="enabled">', {
            html: true,
          });
        },
      })
      .transform(response);
    html.headers.delete("content-length");
    return html;
  });
}

export function createApp(options: AppOptions): Hono<ConsoleEnv> {
  const ciDashboardHandlers =
    options.ciDashboard === undefined
      ? undefined
      : createCiDashboardHandlers(options.ciDashboard);
  const renovateGroupingEnabled =
    options.renovateGroupingEnabled ??
    (() =>
      Promise.resolve(
        managedBooleanDefault("alert-dashboard-renovate-grouping-enabled"),
      ));
  const investigateOptions = {
    series: options.investigate?.series,
    loki: options.investigate?.loki,
    tempo: options.investigate?.tempo,
    grafanaUids: options.investigate?.grafanaUids,
    verifyOperator:
      options.verifyHubOperator ?? options.investigate?.verifyOperator,
  };
  const investigateHandlers = createInvestigateHandlers(investigateOptions);
  const promotionHandlers = createPromotionHandlers({
    baseUrl: options.promotionStatusUrl,
    token: options.opsIngestToken,
    verifyOperator: options.verifyHubOperator,
    fetchImpl: options.promotionFetch,
  });
  const searchOptions = {
    service: options.service,
    ops: options.ops,
    upstreams: options.searchUpstreams,
    hiddenConsoles: options.hiddenConsoles,
    verifyOperator: options.verifyHubOperator,
  };

  const server = createConsoleServer({
    name: "alert-dashboard",
    port: 0,
    logging: { skip: () => true },
    middleware: (app) => {
      app.use("*", async (context: Context, next) => {
        await withSpan("http.request", async (span) => {
          const requestId =
            context.req.header("x-request-id") ?? crypto.randomUUID();
          context.header("x-request-id", requestId);
          span?.setAttributes({
            "http.request.method": context.req.method,
            "url.path": context.req.path,
          });
          const started = performance.now();
          await next();
          const durationMs = performance.now() - started;
          const route = resolveRouteLabel(context);
          options.metrics.observe(
            "alert_dashboard_http_request_duration_seconds",
            durationMs / 1000,
            {
              method: context.req.method,
              route,
              status: String(context.res.status),
            },
          );
          span?.setAttribute("http.route", route);
          span?.setAttribute("http.response.status_code", context.res.status);
          const traceId = span?.spanContext().traceId;
          console.warn(
            JSON.stringify({
              level: "info",
              message: "http_request",
              requestId,
              ...(traceId === undefined ? {} : { traceId }),
              method: context.req.method,
              path: context.req.path,
              route,
              status: context.res.status,
              durationMs: Math.round(durationMs),
            }),
          );
        });
      });

      registerCoreRoutes(app, options);
    },
    routes: (app) => {
      const searchHandlers = createSearchHandlers(app, searchOptions);

      const trpcBodyLimit = bodyLimit({
        maxSize: TRPC_MAX_BYTES,
        onError: (context) => context.json({ error: "Payload too large" }, 413),
      });
      const handleTrpc = (context: Context) =>
        fetchRequestHandler({
          endpoint: "/trpc",
          req: context.req.raw,
          router: appRouter,
          createContext: () => ({
            service: options.service,
            changes: options.changes,
            ops: options.ops,
            digests: options.digests,
            reports: options.reports,
            metrics: options.metrics,
            opsIngestToken: options.opsIngestToken,
            ciDashboard: ciDashboardHandlers,
            hubGraphsEnabled:
              options.hubGraphsEnabled ??
              (() =>
                Promise.resolve(
                  managedBooleanDefault("alert-dashboard-hub-graphs-enabled"),
                )),
            renovateGroupingEnabled,
            investigate: investigateHandlers,
            promotion: promotionHandlers,
            search: searchHandlers,
            request: context.req.raw,
          }),
          onError: ({ error, path, type }) => {
            if (getHTTPStatusCodeFromError(error) >= 500) {
              reportRequestFailure(context, reportableTRPCError(error), {
                route: `/trpc/${path ?? ""}`,
                operation: type,
              });
            }
            console.error(
              JSON.stringify({
                level: "error",
                message: "trpc_error",
                error: error.message,
              }),
            );
          },
        });
      app.use("/trpc", trpcBodyLimit);
      app.use("/trpc/*", trpcBodyLimit);
      app.all("/trpc", handleTrpc);
      app.all("/trpc/*", handleTrpc);

      registerOpsRoutes(app, options);
      registerSupportRoutes(
        app,
        options.supportToken,
        options.verifyHubOperator,
      );
      registerSearchRoutes(app, searchOptions, searchHandlers);
      registerInvestigateRoutes(app, investigateOptions, investigateHandlers);
      if (
        ciDashboardHandlers !== undefined &&
        options.ciDashboard !== undefined
      ) {
        registerCiDashboardRoutes(
          app,
          options.ciDashboard,
          options.opsIngestToken,
          ciDashboardHandlers,
        );
      }
      registerReportRoutes(app, options);
      registerPromotionRoutes(
        app,
        options.promotionStatusUrl,
        options.opsIngestToken,
        {
          verifyOperator: options.verifyHubOperator,
          fetchImpl: options.promotionFetch,
        },
      );

      // `/readyz` above stays core-only; each module reports at `/readyz/<id>`.
      mountModules(app, options.modules ?? []);

      app.all("/api", apiNotFound);
      app.all("/api/*", apiNotFound);
      app.all("/internal", apiNotFound);
      app.all("/internal/*", apiNotFound);

      registerStaticClient(
        app,
        resolveClientRoot(options.clientRoot),
        options.modules?.some((module) => module.id === "experiments") === true,
      );
    },
  });

  server.app.notFound((context) => context.json({ error: "Not found" }, 404));
  server.app.onError((error, context) => {
    const opsResponse = opsErrorResponse(error, context);
    if (opsResponse !== undefined) {
      if (opsResponse.status >= 500) reportRequestFailure(context, error);
      return opsResponse;
    }
    if (error instanceof z.ZodError)
      return context.json(
        { error: "Invalid request", issues: z.treeifyError(error) },
        400,
      );
    reportRequestFailure(context, error);
    console.error(
      JSON.stringify({
        level: "error",
        message: "request_error",
        error: error.message,
      }),
    );
    return context.json({ error: "Internal server error" }, 500);
  });
  return server.app;
}
