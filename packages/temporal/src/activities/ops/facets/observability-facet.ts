import { z } from "zod";
import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import type { LokiClient } from "@shepherdjerred/ops-clients/loki.ts";
import type {
  PrometheusClient,
  PrometheusSample,
} from "@shepherdjerred/ops-clients/prometheus.ts";
import type { ObservabilityFacet } from "@shepherdjerred/ops-model/facets.ts";
import { GRAFANA_URL as PUBLIC_GRAFANA_URL } from "#activities/ops/ops-links.ts";
import { createStructuredLogger } from "#observability/logging.ts";

const log = createStructuredLogger("ops.observability-facet");

/** Strictly below `AUX_FACET_TIMEOUT_MS` (12_000 ms) so one slow query degrades partially instead of dropping the whole facet. */
const OBSERVABILITY_QUERY_TIMEOUT_MS = 8000;

type BoundedQueryOutcome<T> =
  | { readonly status: "ok"; readonly value: T }
  | { readonly status: "timeout" }
  | { readonly status: "error"; readonly error: unknown };

async function runBoundedQuery<T>(
  source: "prometheus" | "tempo" | "loki" | "grafana",
  operation: string,
  timeoutMs: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<BoundedQueryOutcome<T>> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const timeoutPromise = new Promise<{ readonly status: "timeout" }>(
    (resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve({ status: "timeout" });
      }, timeoutMs);
    },
  );

  const runQuery = async (): Promise<BoundedQueryOutcome<T>> => {
    try {
      return { status: "ok", value: await run(controller.signal) };
    } catch (error) {
      return { status: "error", error };
    }
  };

  try {
    const outcome = await Promise.race([runQuery(), timeoutPromise]);
    if (outcome.status === "timeout") {
      log("warning", "Observability query timed out; returning partial facet", {
        source,
        operation,
        timeoutMs,
        unavailable: true,
      });
    } else if (outcome.status === "error") {
      log("warning", "Observability query failed; returning partial facet", {
        source,
        operation,
        unavailable: true,
        error:
          outcome.error instanceof Error
            ? outcome.error.message
            : String(outcome.error),
      });
    }
    return outcome;
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export const OBSERVABILITY_PROM_QUERIES = {
  headSeries: "sum(prometheus_tsdb_head_series)",
  walPlusBlocks:
    "sum(prometheus_tsdb_storage_blocks_bytes) + sum(prometheus_tsdb_wal_storage_bytes)",
  downTargets: "up == 0",
  topMetrics: 'topk(10, count by (__name__) ({__name__=~".+"}))',
  tempoSpanRate: "sum by (service) (rate(traces_spanmetrics_calls_total[5m]))",
  tempoErrorRate:
    'sum by (service) (rate(traces_spanmetrics_calls_total{status_code="STATUS_CODE_ERROR"}[5m])) / clamp_min(sum by (service) (rate(traces_spanmetrics_calls_total[5m])), 1e-9)',
  tempoP95Ms:
    "histogram_quantile(0.95, sum by (service, le) (rate(traces_spanmetrics_latency_bucket[5m]))) * 1000",
} as const;

const GrafanaDashboardItemSchema = z
  .object({
    uid: z.string().min(1),
    title: z.string(),
    folderTitle: z.string().optional(),
    url: z.string().optional(),
  })
  .loose();

const GrafanaSearchSchema = z.array(GrafanaDashboardItemSchema);
const GrafanaDatasourcesSchema = z.array(z.unknown());

function firstScalar(samples: readonly PrometheusSample[]): number | null {
  const val = samples[0]?.value;
  return val !== undefined && Number.isFinite(val) ? val : null;
}

function createPromQuerier(
  prometheus: PrometheusClient,
  source: "prometheus" | "tempo",
  timeoutMs: number,
) {
  return async (
    operation: string,
    query: string,
  ): Promise<PrometheusSample[]> => {
    const outcome = await runBoundedQuery(
      source,
      operation,
      timeoutMs,
      (signal) => prometheus.query(query, signal),
    );
    return outcome.status === "ok" ? outcome.value : [];
  };
}

async function collectPrometheusObservability(
  prometheus: PrometheusClient | undefined,
  timeoutMs: number,
): Promise<ObservabilityFacet["prometheus"]> {
  if (prometheus === undefined) {
    return {
      headSeries: null,
      walPlusBlocksBytes: null,
      downTargets: [],
      topMetricNames: [],
    };
  }
  const query = createPromQuerier(prometheus, "prometheus", timeoutMs);
  const [headSamples, walSamples, downSamples, topSamples] = await Promise.all([
    query("headSeries", OBSERVABILITY_PROM_QUERIES.headSeries),
    query("walPlusBlocks", OBSERVABILITY_PROM_QUERIES.walPlusBlocks),
    query("downTargets", OBSERVABILITY_PROM_QUERIES.downTargets),
    query("topMetrics", OBSERVABILITY_PROM_QUERIES.topMetrics),
  ]);

  const downTargets = downSamples.map((s) => ({
    job: s.metric["job"] ?? "unknown",
    instance: s.metric["instance"] ?? "unknown",
    health: "down",
  }));

  const topMetricNames = topSamples
    .filter((s) => Number.isFinite(s.value))
    .map((s) => ({
      name: s.metric["__name__"] ?? "unknown",
      series: Math.round(s.value),
    }))
    .sort((a, b) => b.series - a.series);

  const headVal = firstScalar(headSamples);
  const walVal = firstScalar(walSamples);

  return {
    headSeries: headVal === null ? null : Math.round(headVal),
    walPlusBlocksBytes: walVal === null ? null : Math.round(walVal),
    downTargets,
    topMetricNames,
  };
}

async function collectTempoRedObservability(
  prometheus: PrometheusClient | undefined,
  timeoutMs: number,
): Promise<ObservabilityFacet["tempo"]> {
  if (prometheus === undefined) {
    return { servicesRed: [] };
  }
  const query = createPromQuerier(prometheus, "tempo", timeoutMs);
  const [rateSamples, errSamples, p95Samples] = await Promise.all([
    query("tempoSpanRate", OBSERVABILITY_PROM_QUERIES.tempoSpanRate),
    query("tempoErrorRate", OBSERVABILITY_PROM_QUERIES.tempoErrorRate),
    query("tempoP95Ms", OBSERVABILITY_PROM_QUERIES.tempoP95Ms),
  ]);

  const errByService = new Map<string, number>();
  for (const s of errSamples) {
    const svc = s.metric["service"] ?? "";
    if (svc !== "" && Number.isFinite(s.value)) {
      errByService.set(svc, Math.max(0, Math.min(1, s.value)));
    }
  }
  const p95ByService = new Map<string, number>();
  for (const s of p95Samples) {
    const svc = s.metric["service"] ?? "";
    if (svc !== "" && Number.isFinite(s.value)) {
      p95ByService.set(svc, Math.round(s.value * 10) / 10);
    }
  }

  const servicesRed = rateSamples
    .flatMap((s): ObservabilityFacet["tempo"]["servicesRed"] => {
      const service = s.metric["service"] ?? "";
      if (service === "" || !Number.isFinite(s.value)) {
        return [];
      }
      return [
        {
          service,
          spanRate: Math.round(s.value * 100) / 100,
          errorRate:
            Math.round((errByService.get(service) ?? 0) * 10_000) / 10_000,
          p95Ms: p95ByService.get(service) ?? null,
        },
      ];
    })
    .sort(
      (a, b) => b.spanRate - a.spanRate || a.service.localeCompare(b.service),
    );

  return { servicesRed };
}

async function collectLokiObservability(
  loki: LokiClient | undefined,
  now: Date,
  timeoutMs: number,
): Promise<ObservabilityFacet["loki"]> {
  if (loki === undefined) {
    return {
      ingestedBytes24h: null,
      noisyNamespaces: [],
      warningEvents: [],
      rulerRulesCount: 0,
    };
  }
  const [volOutcome, errOutcome, warnOutcome, rulesOutcome] = await Promise.all(
    [
      runBoundedQuery("loki", "namespaceVolume24h", timeoutMs, () =>
        loki.namespaceVolume24h(now),
      ),
      runBoundedQuery("loki", "errorVolumeByNamespace", timeoutMs, () =>
        loki.errorVolumeByNamespace("1h", now),
      ),
      runBoundedQuery("loki", "warningEvents1h", timeoutMs, () =>
        loki.warningEvents1h(now),
      ),
      runBoundedQuery("loki", "rulerRulesCount", timeoutMs, () =>
        loki.rulerRulesCount(),
      ),
    ],
  );

  const volumes = volOutcome.status === "ok" ? volOutcome.value : null;
  const errors = errOutcome.status === "ok" ? errOutcome.value : [];
  const warnings = warnOutcome.status === "ok" ? warnOutcome.value : [];
  const rulerRulesCount = rulesOutcome.status === "ok" ? rulesOutcome.value : 0;

  const errByNs = new Map(
    errors.map((e) => [e.namespace, Math.round(e.lines)]),
  );
  const ingestedBytes24h =
    volumes === null
      ? null
      : Math.round(volumes.reduce((sum, v) => sum + v.bytes, 0));

  const noisyNamespaces = (volumes ?? []).slice(0, 15).map((v) => ({
    namespace: v.namespace,
    bytes24h: Math.round(v.bytes),
    errorLines1h: errByNs.get(v.namespace) ?? 0,
  }));

  const warningEvents = warnings.slice(0, 20).map((w) => ({
    namespace: w.namespace,
    reason: w.reason,
    count1h: Math.round(w.count),
  }));

  return {
    ingestedBytes24h,
    noisyNamespaces,
    warningEvents,
    rulerRulesCount,
  };
}

async function fetchGrafanaJson<T>(
  operation: string,
  url: URL,
  schema: z.ZodType<T>,
  ctx: { headers: Record<string, string>; fetchImpl: Fetch; timeoutMs: number },
): Promise<T | null> {
  const outcome = await runBoundedQuery(
    "grafana",
    operation,
    ctx.timeoutMs,
    async (signal) => {
      const response = await ctx.fetchImpl(url, {
        headers: ctx.headers,
        signal,
      });
      if (!response.ok) {
        await response.body?.cancel();
        return null;
      }
      const parsed = schema.safeParse(await response.json());
      return parsed.success ? parsed.data : null;
    },
  );
  return outcome.status === "ok" ? outcome.value : null;
}

async function collectGrafanaObservability(input: {
  grafanaUrl?: string | undefined;
  grafanaApiKey?: string | undefined;
  fetchImpl: Fetch;
  timeoutMs: number;
}): Promise<ObservabilityFacet["grafana"]> {
  const baseUrl = (input.grafanaUrl ?? Bun.env["GRAFANA_URL"] ?? "").trim();
  if (baseUrl === "") {
    return { datasourcesCount: 0, dashboardsCount: 0, dashboards: [] };
  }
  const apiKey = (
    input.grafanaApiKey ??
    Bun.env["GRAFANA_API_KEY"] ??
    ""
  ).trim();
  const ctx = {
    headers: {
      accept: "application/json",
      ...(apiKey === "" ? {} : { authorization: `Bearer ${apiKey}` }),
    },
    fetchImpl: input.fetchImpl,
    timeoutMs: input.timeoutMs,
  };

  const [rawDashboards, rawDatasources] = await Promise.all([
    fetchGrafanaJson(
      "dashboards",
      new URL("/api/search?type=dash-db&limit=500", baseUrl),
      GrafanaSearchSchema,
      ctx,
    ),
    fetchGrafanaJson(
      "datasources",
      new URL("/api/datasources", baseUrl),
      GrafanaDatasourcesSchema,
      ctx,
    ),
  ]);

  const dashboards = (rawDashboards ?? []).map((d) => ({
    uid: d.uid,
    title: d.title,
    ...(d.folderTitle === undefined ? {} : { folder: d.folderTitle }),
    url:
      d.url?.startsWith("http") === true
        ? d.url
        : `${PUBLIC_GRAFANA_URL}${d.url ?? `/d/${encodeURIComponent(d.uid)}`}`,
  }));

  return {
    datasourcesCount: rawDatasources?.length ?? 0,
    dashboardsCount: dashboards.length,
    dashboards,
  };
}

export async function collectObservabilityFacet(input: {
  prometheus?: PrometheusClient;
  loki?: LokiClient;
  grafanaUrl?: string | undefined;
  grafanaApiKey?: string | undefined;
  fetchImpl?: Fetch;
  now?: Date;
  queryTimeoutMs?: number | undefined;
}): Promise<ObservabilityFacet> {
  const now = input.now ?? new Date();
  const fetchImpl = input.fetchImpl ?? fetch;
  const timeoutMs = input.queryTimeoutMs ?? OBSERVABILITY_QUERY_TIMEOUT_MS;
  const [prometheus, tempo, loki, grafana] = await Promise.all([
    collectPrometheusObservability(input.prometheus, timeoutMs),
    collectTempoRedObservability(input.prometheus, timeoutMs),
    collectLokiObservability(input.loki, now, timeoutMs),
    collectGrafanaObservability({
      grafanaUrl: input.grafanaUrl,
      grafanaApiKey: input.grafanaApiKey,
      fetchImpl,
      timeoutMs,
    }),
  ]);

  return {
    prometheus,
    loki,
    tempo,
    grafana,
  };
}
