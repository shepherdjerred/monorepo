import { Temporal } from "@js-temporal/polyfill";
import { z } from "zod";

import type { PreviewPort } from "#application/ports";
import type { AlertDetail, PreviewInput, Previews } from "#shared/schema";

const GrafanaDataSchema = z.json();
const TraceIdSchema = z.string().regex(/^(?:[0-9a-f]{16}|[0-9a-f]{32})$/iu);
const QuerySchema = z.string().trim().min(1).max(2000);
const SafeLabelValueSchema = z
  .string()
  .max(200)
  .regex(/^[\w.:/@+-]+$/u);

type GrafanaPreviewOptions = {
  baseUrl: string;
  token: string;
  prometheusUid: string;
  lokiUid: string;
  tempoUid: string;
  allowedGeneratorHosts: readonly string[];
};

type PreviewResult = Previews["prometheus"];

export class GrafanaPreviewClient implements PreviewPort {
  readonly #options: GrafanaPreviewOptions;

  constructor(options: GrafanaPreviewOptions) {
    const parsedUrl = z.url().safeParse(options.baseUrl);
    if (!parsedUrl.success) throw parsedUrl.error;
    this.#options = {
      ...options,
      baseUrl: parsedUrl.data.replace(/\/$/u, ""),
    };
  }

  async health(): Promise<boolean> {
    const response = await fetch(`${this.#options.baseUrl}/api/health`, {
      headers: this.#headers(),
      signal: AbortSignal.timeout(5000),
    });
    return response.ok;
  }

  /**
   * Executes a bounded Loki `query_range` request through Grafana's datasource
   * proxy so Hub can investigate log streams without a direct `LOKI_URL`.
   */
  async queryLokiRange(input: {
    readonly query: string;
    readonly fromMs: number;
    readonly toMs: number;
    readonly limit: number;
    readonly direction?: "backward" | "forward";
    readonly signal?: AbortSignal;
  }): Promise<unknown> {
    const parsedQuery = QuerySchema.parse(input.query);
    const limit = Math.max(1, Math.min(500, Math.trunc(input.limit)));
    const url = this.#datasourceUrl(
      this.#options.lokiUid,
      "/loki/api/v1/query_range",
    );
    url.searchParams.set("query", parsedQuery);
    url.searchParams.set("start", `${String(Math.trunc(input.fromMs))}000000`);
    url.searchParams.set("end", `${String(Math.trunc(input.toMs))}000000`);
    url.searchParams.set("limit", String(limit));
    url.searchParams.set("direction", input.direction ?? "backward");
    return this.#get(url, input.signal);
  }

  async previews(input: PreviewInput, alert: AlertDetail): Promise<Previews> {
    const from = Temporal.Instant.from(input.from);
    const to = Temporal.Instant.from(input.to);
    if (Temporal.Instant.compare(from, to) >= 0)
      throw new Error("Preview start must precede end");
    if (to.since(from).total({ unit: "hours" }) > 24)
      throw new Error("Preview range exceeds 24 hours");
    const [prometheus, loki, tempo] = await Promise.all([
      this.#capture(() => this.#prometheus(alert, from, to)),
      this.#capture(() => this.#loki(alert, from, to)),
      this.#capture(() => this.#tempo(alert)),
    ]);
    return { prometheus, loki, tempo };
  }

  async #capture(load: () => Promise<PreviewResult>): Promise<PreviewResult> {
    try {
      return await load();
    } catch (error) {
      return {
        status: "error",
        reason: error instanceof Error ? error.message : String(error),
      };
    }
  }

  async #prometheus(
    alert: AlertDetail,
    from: Temporal.Instant,
    to: Temporal.Instant,
  ): Promise<PreviewResult> {
    const query = this.#prometheusQuery(alert);
    if (query === null)
      return {
        status: "unavailable",
        reason: "No safe Prometheus query metadata",
      };
    const intervalSeconds = Math.max(
      1,
      Math.ceil(to.since(from).total({ unit: "seconds" }) / 1000),
    );
    const url = this.#datasourceUrl(
      this.#options.prometheusUid,
      "/api/v1/query_range",
    );
    url.searchParams.set("query", query);
    url.searchParams.set("start", String(from.epochMilliseconds / 1000));
    url.searchParams.set("end", String(to.epochMilliseconds / 1000));
    url.searchParams.set("step", String(intervalSeconds));
    return { status: "available", query, data: await this.#get(url) };
  }

  async #loki(
    alert: AlertDetail,
    from: Temporal.Instant,
    to: Temporal.Instant,
  ): Promise<PreviewResult> {
    const candidates = [
      { key: "service_name", value: alert.labels["service_name"] },
      { key: "namespace", value: alert.labels["namespace"] },
      { key: "container", value: alert.labels["container"] },
      { key: "pod", value: alert.labels["pod"] },
    ];
    const matchers = candidates.flatMap(({ key, value }) => {
      const parsed = SafeLabelValueSchema.safeParse(value);
      return parsed.success ? [`${key}="${parsed.data}"`] : [];
    });
    const override = alert.annotations["alert_dashboard_logql"];
    let query: string | null;
    if (override === undefined) {
      query = matchers.length === 0 ? null : `{${matchers.join(",")}}`;
    } else {
      const parsedOverride = QuerySchema.safeParse(override);
      if (!parsedOverride.success) throw parsedOverride.error;
      query = parsedOverride.data;
    }
    if (query === null)
      return { status: "unavailable", reason: "No safe Loki label matchers" };
    const url = this.#datasourceUrl(
      this.#options.lokiUid,
      "/loki/api/v1/query_range",
    );
    url.searchParams.set("query", query);
    url.searchParams.set("start", from.epochNanoseconds.toString());
    url.searchParams.set("end", to.epochNanoseconds.toString());
    url.searchParams.set("limit", "100");
    url.searchParams.set("direction", "backward");
    return { status: "available", query, data: await this.#get(url) };
  }

  async #tempo(alert: AlertDetail): Promise<PreviewResult> {
    const candidate =
      alert.annotations["alert_dashboard_trace_id"] ??
      alert.annotations["trace_id"] ??
      alert.labels["trace_id"];
    const parsed = TraceIdSchema.safeParse(candidate);
    if (!parsed.success)
      return { status: "unavailable", reason: "No valid trace ID metadata" };
    const url = this.#datasourceUrl(
      this.#options.tempoUid,
      `/api/traces/${parsed.data}`,
    );
    return {
      status: "available",
      query: parsed.data,
      data: await this.#get(url),
    };
  }

  #prometheusQuery(alert: AlertDetail): string | null {
    const override = alert.annotations["alert_dashboard_promql"];
    if (override !== undefined) {
      const parsedOverride = QuerySchema.safeParse(override);
      if (!parsedOverride.success) throw parsedOverride.error;
      return parsedOverride.data;
    }
    if (alert.generatorUrl === null) return null;
    const generator = new URL(alert.generatorUrl);
    if (generator.protocol !== "https:" && generator.protocol !== "http:")
      return null;
    if (!this.#options.allowedGeneratorHosts.includes(generator.hostname))
      return null;
    const expression =
      generator.searchParams.get("g0.expr") ??
      generator.searchParams.get("expr");
    if (expression === null) return null;
    const parsedExpression = QuerySchema.safeParse(expression);
    if (!parsedExpression.success) throw parsedExpression.error;
    return parsedExpression.data;
  }

  #datasourceUrl(uid: string, path: string): URL {
    return new URL(
      `/api/datasources/proxy/uid/${encodeURIComponent(uid)}${path}`,
      this.#options.baseUrl,
    );
  }

  #headers(): HeadersInit {
    return {
      Accept: "application/json",
      Authorization: `Bearer ${this.#options.token}`,
    };
  }

  async #get(
    url: URL,
    signal?: AbortSignal,
  ): Promise<z.infer<typeof GrafanaDataSchema>> {
    const timeout = AbortSignal.timeout(10_000);
    const response = await fetch(url, {
      headers: this.#headers(),
      signal:
        signal === undefined ? timeout : AbortSignal.any([timeout, signal]),
    });
    const body = await response.text();
    if (!response.ok)
      throw new Error(`Grafana returned ${String(response.status)}: ${body}`);
    return GrafanaDataSchema.parse(JSON.parse(body));
  }
}
