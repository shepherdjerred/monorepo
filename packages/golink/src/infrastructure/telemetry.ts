import { createConsoleRegistry } from "@shepherdjerred/console-server";
import { Counter, Gauge, type Registry } from "prom-client";
import {
  flushServerErrors,
  initServerErrorReporting,
  reportServerError,
} from "@shepherdjerred/errors-config/server";
import {
  initOtelTracing,
  type OtelTracingHandle,
} from "@shepherdjerred/otel-ts";
import type { LinkItem, LinkKind } from "#shared/contract.ts";
import type { Bootstrap } from "./config.ts";

const ALL_LINK_KINDS: readonly LinkKind[] = [
  "manual",
  "ingress",
  "site",
  "alias",
  "shortcut",
];

export type GolinkMetrics = {
  readonly register: Registry;
  readonly redirectsTotal: Counter<"kind">;
  readonly linksConfigured: Gauge<"kind">;
  readonly updateLinksConfigured: (
    links: readonly LinkItem[],
    shortcutCount: number,
  ) => void;
};

/**
 * Go link's own metrics on the console registry, which carries
 * `service="golink"`, the `golink_` process metrics and the kit's
 * `golink_http_request_duration_seconds`.
 */
export function createGolinkMetrics(
  register: Registry = createConsoleRegistry("golink"),
): GolinkMetrics {
  const redirectsTotal = new Counter({
    name: "golink_redirects_total",
    help: "Total HTTP redirects served by golink, partitioned by resolved link kind",
    labelNames: ["kind"] as const,
    registers: [register],
  });

  const linksConfigured = new Gauge({
    name: "golink_links_configured",
    help: "Currently configured links and shortcuts in golink by kind",
    labelNames: ["kind"] as const,
    registers: [register],
  });

  for (const kind of ALL_LINK_KINDS) {
    linksConfigured.set({ kind }, 0);
  }

  return {
    register,
    redirectsTotal,
    linksConfigured,
    updateLinksConfigured: (links, shortcutCount) => {
      const counts = new Map<LinkKind, number>();
      for (const kind of ALL_LINK_KINDS) {
        counts.set(kind, 0);
      }
      for (const item of links) {
        counts.set(item.kind, (counts.get(item.kind) ?? 0) + 1);
      }
      counts.set("shortcut", shortcutCount);
      for (const [kind, count] of counts.entries()) {
        linksConfigured.set({ kind }, count);
      }
    },
  };
}

let tracing: OtelTracingHandle | undefined;

export function initializeTelemetry(
  config: Bootstrap,
  telemetryEnabled: boolean,
): void {
  initServerErrorReporting({
    ERRORS_DSN: config.ERRORS_DSN,
    ENVIRONMENT: config.ENVIRONMENT,
    VERSION: config.VERSION,
  });
  // The console server's request spans use this global tracer provider.
  tracing = initOtelTracing({
    serviceName: "golink",
    enabled: telemetryEnabled,
    endpoint: config.OTEL_EXPORTER_OTLP_ENDPOINT,
  });
}

export function reportError(
  error: unknown,
  context?: Parameters<typeof reportServerError>[1],
): void {
  reportServerError(error, context);
}

export async function shutdownTelemetry(): Promise<void> {
  const active = tracing;
  tracing = undefined;
  await Promise.all([active?.shutdown(), flushServerErrors()]);
}
