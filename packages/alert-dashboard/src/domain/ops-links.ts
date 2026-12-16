import type { Service } from "@shepherdjerred/ops-model/catalog.ts";
import type { Link } from "@shepherdjerred/ops-model/snapshot.ts";
import {
  TOOL_HOSTS,
  argocdApplicationLink,
  grafanaDashboardLink,
  grafanaPyroscopeExploreUrl,
} from "@shepherdjerred/ops-model/tool-links.ts";

export type GrafanaDatasourceUids = {
  prometheus: string;
  loki: string;
  tempo: string;
};

export type GrafanaExploreRange =
  | { readonly from: string; readonly to: string }
  | { readonly fromMs: number; readonly toMs: number };

const DEFAULT_RANGE = { from: "now-6h", to: "now" } as const;

function resolveExploreRange(range?: GrafanaExploreRange): {
  from: string;
  to: string;
} {
  if (range === undefined) return { ...DEFAULT_RANGE };
  if ("fromMs" in range) {
    return {
      from: String(Math.max(0, Math.round(range.fromMs))),
      to: String(Math.max(0, Math.round(range.toMs))),
    };
  }
  return { from: range.from, to: range.to };
}

function escapeRegex(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`);
}

function alternation(values: readonly string[]): string {
  return values.map((value) => escapeRegex(value)).join("|");
}

function exploreUrl(
  datasource: { type: string; uid: string },
  query: Record<string, string>,
  range?: GrafanaExploreRange,
): string {
  const panes = {
    a: {
      datasource: datasource.uid,
      queries: [{ refId: "A", datasource, ...query }],
      range: resolveExploreRange(range),
    },
  };
  // The browser-facing host, not the in-cluster `GRAFANA_URL` the server
  // calls: that address is unreachable from a browser.
  const url = new URL("/explore", TOOL_HOSTS.grafana);
  url.searchParams.set("schemaVersion", "1");
  url.searchParams.set("orgId", "1");
  url.searchParams.set("panes", JSON.stringify(panes));
  return url.toString();
}

/** Builds a Grafana Explore URL for a PromQL query preserving `[fromMs, toMs]`. */
export function grafanaExploreMetricsUrl(input: {
  readonly expr: string;
  readonly prometheusUid?: string;
  readonly range?: GrafanaExploreRange;
}): string {
  return exploreUrl(
    { type: "prometheus", uid: input.prometheusUid ?? "prometheus" },
    { expr: input.expr, editorMode: "code", range: "true" },
    input.range,
  );
}

/** Builds a Grafana Explore URL for a LogQL query preserving `[fromMs, toMs]`. */
export function grafanaExploreLogsUrl(input: {
  readonly expr: string;
  readonly lokiUid?: string;
  readonly range?: GrafanaExploreRange;
}): string {
  return exploreUrl(
    { type: "loki", uid: input.lokiUid ?? "loki" },
    { expr: input.expr, editorMode: "code", queryType: "range" },
    input.range,
  );
}

/** Builds a Grafana Explore URL for a TraceQL query or trace ID preserving `[fromMs, toMs]`. */
export function grafanaExploreTracesUrl(input: {
  readonly query: string;
  readonly tempoUid?: string;
  readonly range?: GrafanaExploreRange;
}): string {
  return exploreUrl(
    { type: "tempo", uid: input.tempoUid ?? "tempo" },
    { queryType: "traceql", query: input.query },
    input.range,
  );
}

/** LogQL selector for every namespace the service owns. */
export function serviceLogQuery(service: Service): string {
  return `{namespace=~"${alternation(service.namespaces)}"}`;
}

/**
 * TraceQL over `service.name`. Workloads set `OTEL_SERVICE_NAME` to their
 * namespace or catalog id, and no k8s attributes processor adds a namespace
 * resource attribute, so the id and namespaces are the join keys.
 */
export function serviceTraceQuery(service: Service): string {
  const names = [...new Set([service.id, ...service.namespaces])];
  return `{ resource.service.name =~ "${alternation(names)}" }`;
}

export function serviceMetricsQuery(service: Service): string {
  return `sum by (pod) (rate(container_cpu_usage_seconds_total{namespace=~"${alternation(service.namespaces)}", container!=""}[5m]))`;
}

/** Drill-down links for one catalog service. */
export function serviceLinks(
  service: Service,
  uids: GrafanaDatasourceUids,
  range?: GrafanaExploreRange,
): Link[] {
  const links: Link[] = [];
  const primaryNamespace = service.namespaces[0];
  if (primaryNamespace !== undefined) {
    links.push(
      {
        kind: "logs",
        label: "Logs",
        url: exploreUrl(
          { type: "loki", uid: uids.loki },
          { expr: serviceLogQuery(service) },
          range,
        ),
      },
      {
        kind: "traces",
        label: "Traces",
        url: exploreUrl(
          { type: "tempo", uid: uids.tempo },
          { queryType: "traceql", query: serviceTraceQuery(service) },
          range,
        ),
      },
      {
        kind: "metrics",
        label: "CPU by pod",
        url: exploreUrl(
          { type: "prometheus", uid: uids.prometheus },
          { expr: serviceMetricsQuery(service) },
          range,
        ),
      },
      {
        kind: "profiles",
        label: "Profiles",
        url:
          range === undefined
            ? grafanaPyroscopeExploreUrl({
                grafanaUrl: TOOL_HOSTS.grafana,
                namespace: primaryNamespace,
              })
            : exploreUrl(
                { type: "grafana-pyroscope-datasource", uid: "pyroscope" },
                {
                  queryType: "both",
                  profileTypeId: "process_cpu:cpu:nanoseconds:cpu:nanoseconds",
                  labelSelector: `{namespace=${JSON.stringify(primaryNamespace)}}`,
                },
                range,
              ),
      },
    );
  }
  for (const dashboard of service.grafanaDashboards) {
    links.push({
      ...grafanaDashboardLink(dashboard),
      label: `Dashboard ${dashboard}`,
    });
  }
  for (const app of service.argoApps) {
    links.push(argocdApplicationLink(app));
  }
  return links;
}
