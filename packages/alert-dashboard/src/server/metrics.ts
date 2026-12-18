type MetricName =
  | "alert_dashboard_webhook_total"
  | "alert_dashboard_reconciliation_total"
  | "alert_dashboard_preview_failure_total"
  | "alert_dashboard_email_attempt_total"
  | "alert_dashboard_homeassistant_attempt_total"
  | "alert_dashboard_ops_ingest_total"
  | "alert_dashboard_ops_digest_total"
  | "alert_dashboard_report_ingest_total"
  | "alert_dashboard_trpc_requests_total"
  | "feature_flag_evaluations_total"
  | "feature_flag_errors_total";

type GaugeName =
  | "alert_dashboard_email_enabled"
  | "alert_dashboard_email_outbox_depth"
  | "alert_dashboard_failed_email_outbox_depth"
  | "alert_dashboard_oldest_pending_email_timestamp_seconds"
  | "alert_dashboard_last_reconciliation_timestamp_seconds"
  | "alert_dashboard_reconciliation_drift"
  | "alert_dashboard_open_alerts"
  | "alert_dashboard_ops_last_ingest_timestamp_seconds"
  | "feature_flag_provider_ready"
  | "feature_flag_provider_info"
  | "feature_flag_snapshot_age_seconds";

type HistogramName = "alert_dashboard_http_request_duration_seconds";

const HTTP_DURATION_BUCKETS = [
  0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10,
] as const;

type HistogramEntry = {
  readonly name: HistogramName;
  readonly labels: Readonly<Record<string, string>>;
  readonly bucketCounts: number[];
  count: number;
  sum: number;
};

function metricKey(
  name: string,
  labels: Readonly<Record<string, string>>,
): string {
  const suffix = Object.entries(labels)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join(",");
  return suffix.length === 0 ? name : `${name}{${suffix}}`;
}

export class Metrics {
  readonly #counters = new Map<string, number>();
  readonly #gauges = new Map<string, number>();
  readonly #histograms = new Map<string, HistogramEntry>();

  increment(
    name: MetricName,
    labels: Readonly<Record<string, string>> = {},
    amount = 1,
  ): void {
    const key = metricKey(name, labels);
    this.#counters.set(key, (this.#counters.get(key) ?? 0) + amount);
  }

  gauge(
    name: GaugeName,
    value: number,
    labels: Readonly<Record<string, string>> = {},
  ): void {
    this.#gauges.set(metricKey(name, labels), value);
  }

  observe(
    name: HistogramName,
    valueSeconds: number,
    labels: Readonly<Record<string, string>> = {},
  ): void {
    const key = metricKey(name, labels);
    let entry = this.#histograms.get(key);
    if (entry === undefined) {
      entry = {
        name,
        labels: { ...labels },
        bucketCounts: HTTP_DURATION_BUCKETS.map(() => 0),
        count: 0,
        sum: 0,
      };
      this.#histograms.set(key, entry);
    }
    for (const [index, upperBound] of HTTP_DURATION_BUCKETS.entries()) {
      if (valueSeconds <= upperBound) {
        entry.bucketCounts[index] = (entry.bucketCounts[index] ?? 0) + 1;
      }
    }
    entry.count += 1;
    entry.sum += valueSeconds;
  }

  clearGauge(name: GaugeName): void {
    for (const key of this.#gauges.keys()) {
      if (key === name || key.startsWith(`${name}{`)) this.#gauges.delete(key);
    }
  }

  render(): string {
    const lines: string[] = [];
    const counterFamilies = new Set<string>();
    for (const [sample, value] of [...this.#counters.entries()].sort(
      ([left], [right]) => left.localeCompare(right),
    )) {
      const labelsStart = sample.indexOf("{");
      const family = labelsStart === -1 ? sample : sample.slice(0, labelsStart);
      if (!counterFamilies.has(family)) {
        lines.push(`# TYPE ${family} counter`);
        counterFamilies.add(family);
      }
      lines.push(`${sample} ${String(value)}`);
    }
    const gaugeFamilies = new Set<string>();
    for (const [sample, value] of [...this.#gauges.entries()].sort(
      ([left], [right]) => left.localeCompare(right),
    )) {
      const labelsStart = sample.indexOf("{");
      const family = labelsStart === -1 ? sample : sample.slice(0, labelsStart);
      if (!gaugeFamilies.has(family)) {
        lines.push(`# TYPE ${family} gauge`);
        gaugeFamilies.add(family);
      }
      lines.push(`${sample} ${String(value)}`);
    }
    const histogramFamilies = new Set<string>();
    for (const [, entry] of [...this.#histograms.entries()].sort(
      ([left], [right]) => left.localeCompare(right),
    )) {
      if (!histogramFamilies.has(entry.name)) {
        lines.push(`# TYPE ${entry.name} histogram`);
        histogramFamilies.add(entry.name);
      }
      for (const [index, upperBound] of HTTP_DURATION_BUCKETS.entries()) {
        lines.push(
          `${metricKey(`${entry.name}_bucket`, { ...entry.labels, le: String(upperBound) })} ${String(entry.bucketCounts[index] ?? 0)}`,
        );
      }
      lines.push(
        `${metricKey(`${entry.name}_bucket`, { ...entry.labels, le: "+Inf" })} ${String(entry.count)}`,
      );
      lines.push(
        `${metricKey(`${entry.name}_sum`, entry.labels)} ${String(entry.sum)}`,
      );
      lines.push(
        `${metricKey(`${entry.name}_count`, entry.labels)} ${String(entry.count)}`,
      );
    }
    return `${lines.join("\n")}\n`;
  }
}
