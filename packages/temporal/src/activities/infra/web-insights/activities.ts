import { createActivityObservability } from "#activities/activity-observability.ts";
import {
  WEB_INSIGHTS_BING_TARGETS,
  WEB_INSIGHTS_CLOUDFLARE_HOSTS,
  WEB_INSIGHTS_GSC_TARGETS,
  WEB_INSIGHTS_PSI_TARGETS,
} from "#config/web-insights-targets.ts";
import {
  webInsightsAiBotErrorRate24h,
  webInsightsAiBotRequests24h,
  webInsightsBingCrawlErrors,
  webInsightsBingInIndex,
  webInsightsGscClicks7d,
  webInsightsGscImpressions7d,
  webInsightsGscSitemapsSubmitted,
  webInsightsLastRunTimestamp,
  webInsightsPsiScore,
} from "#observability/metrics-web-insights.ts";
import type {
  WebInsightsBingTarget,
  WebInsightsCloudflareHostTarget,
  WebInsightsGscTarget,
  WebInsightsPsiTarget,
  WebInsightsRunReport,
  WebInsightsSourceSummary,
} from "#shared/web-insights/types.ts";
import {
  collectBingSource,
  collectCloudflareSource,
  collectGscSource,
  collectPsiSource,
} from "./collectors.ts";
import { collectCloudflareR2Usage } from "./r2-usage.ts";

const { jsonLog } = createActivityObservability("web-insights", "webInsights");

export type WebInsightsCredentials = {
  readonly gscServiceAccountJson?: string | undefined;
  readonly bingApiKey?: string | undefined;
  readonly cloudflareToken?: string | undefined;
  readonly googleApiKey?: string | undefined;
};

export type CollectWebInsightsOptions = {
  readonly credentials?: WebInsightsCredentials | undefined;
  readonly gscTargets?: readonly WebInsightsGscTarget[] | undefined;
  readonly bingTargets?: readonly WebInsightsBingTarget[] | undefined;
  readonly cloudflareHosts?:
    | readonly WebInsightsCloudflareHostTarget[]
    | undefined;
  readonly psiTargets?: readonly WebInsightsPsiTarget[] | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly now?: Date | undefined;
};

function readCredentialsFromEnv(): WebInsightsCredentials {
  return {
    gscServiceAccountJson: Bun.env["GSC_SERVICE_ACCOUNT_JSON"],
    bingApiKey: Bun.env["BING_WEBMASTER_API_KEY"],
    cloudflareToken:
      Bun.env["CLOUDFLARE_WEB_INSIGHTS_API_TOKEN"] ??
      Bun.env["CLOUDFLARE_API_TOKEN"],
    googleApiKey: Bun.env["GOOGLE_WEB_INSIGHTS_API_KEY"],
  };
}

function sourceSucceeded(
  summary: WebInsightsSourceSummary | undefined,
): boolean {
  return (
    summary !== undefined &&
    (summary.status === "ok" || summary.status === "partial")
  );
}

function recordGscMetrics(report: WebInsightsRunReport): void {
  webInsightsGscClicks7d.reset();
  webInsightsGscImpressions7d.reset();
  webInsightsGscSitemapsSubmitted.reset();
  for (const sample of report.gsc) {
    webInsightsGscClicks7d.set({ site: sample.site }, sample.clicks7d);
    webInsightsGscImpressions7d.set(
      { site: sample.site },
      sample.impressions7d,
    );
    webInsightsGscSitemapsSubmitted.set(
      { site: sample.site },
      sample.sitemapsSubmitted,
    );
  }
  webInsightsLastRunTimestamp.set({ source: "gsc" }, report.timestampSeconds);
}

function recordBingMetrics(report: WebInsightsRunReport): void {
  webInsightsBingInIndex.reset();
  webInsightsBingCrawlErrors.reset();
  for (const sample of report.bing) {
    webInsightsBingInIndex.set({ site: sample.site }, sample.inIndex);
    webInsightsBingCrawlErrors.set({ site: sample.site }, sample.crawlErrors);
  }
  webInsightsLastRunTimestamp.set({ source: "bing" }, report.timestampSeconds);
}

function recordCloudflareMetrics(report: WebInsightsRunReport): void {
  webInsightsAiBotRequests24h.reset();
  webInsightsAiBotErrorRate24h.reset();
  for (const sample of report.cloudflare) {
    const labels = { host: sample.host, bot_category: sample.botCategory };
    webInsightsAiBotRequests24h.set(labels, sample.requests24h);
    webInsightsAiBotErrorRate24h.set(labels, sample.errorRate24h);
  }
  webInsightsLastRunTimestamp.set(
    { source: "cloudflare" },
    report.timestampSeconds,
  );
}

function recordPsiMetrics(report: WebInsightsRunReport): void {
  webInsightsPsiScore.reset();
  for (const sample of report.psi) {
    for (const [category, score] of Object.entries(sample.scores)) {
      if (typeof score === "number") {
        webInsightsPsiScore.set({ site: sample.site, category }, score);
      }
    }
  }
  webInsightsLastRunTimestamp.set({ source: "psi" }, report.timestampSeconds);
}

/**
 * Synchronously update Prometheus gauges per succeeding source so scrapes never
 * observe partial updates and failed/skipped sources retain aging timestamps.
 */
export function recordWebInsightsMetrics(report: WebInsightsRunReport): void {
  const bySource = new Map(report.sources.map((s) => [s.source, s]));

  if (sourceSucceeded(bySource.get("gsc"))) recordGscMetrics(report);
  if (sourceSucceeded(bySource.get("bing"))) recordBingMetrics(report);
  if (sourceSucceeded(bySource.get("cloudflare"))) {
    recordCloudflareMetrics(report);
  }
  if (sourceSucceeded(bySource.get("psi"))) recordPsiMetrics(report);
}

export async function collectAllWebInsights(
  options: CollectWebInsightsOptions = {},
): Promise<WebInsightsRunReport> {
  const credentials = options.credentials ?? readCredentialsFromEnv();
  const now = options.now ?? new Date();
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;

  const gscTargets = options.gscTargets ?? WEB_INSIGHTS_GSC_TARGETS;
  const bingTargets = options.bingTargets ?? WEB_INSIGHTS_BING_TARGETS;
  const cloudflareHosts =
    options.cloudflareHosts ?? WEB_INSIGHTS_CLOUDFLARE_HOSTS;
  const psiTargets = options.psiTargets ?? WEB_INSIGHTS_PSI_TARGETS;

  const [gscSettled, bingSettled, cloudflareSettled, psiSettled] =
    await Promise.allSettled([
      collectGscSource({
        targets: gscTargets,
        serviceAccountJson: credentials.gscServiceAccountJson,
        now,
        fetchImpl,
      }),
      collectBingSource({
        targets: bingTargets,
        apiKey: credentials.bingApiKey,
        fetchImpl,
      }),
      collectCloudflareSource({
        targets: cloudflareHosts,
        token: credentials.cloudflareToken,
        now,
        fetchImpl,
      }),
      collectPsiSource({
        targets: psiTargets,
        apiKey: credentials.googleApiKey,
        fetchImpl,
      }),
    ]);

  const gscOutcome =
    gscSettled.status === "fulfilled"
      ? gscSettled.value
      : {
          summary: {
            source: "gsc" as const,
            status: "failed" as const,
            itemsCollected: 0,
            itemsExpected: gscTargets.length,
            errors: [String(gscSettled.reason)],
          },
          samples: [],
        };

  const bingOutcome =
    bingSettled.status === "fulfilled"
      ? bingSettled.value
      : {
          summary: {
            source: "bing" as const,
            status: "failed" as const,
            itemsCollected: 0,
            itemsExpected: bingTargets.length,
            errors: [String(bingSettled.reason)],
          },
          samples: [],
        };

  const cloudflareOutcome =
    cloudflareSettled.status === "fulfilled"
      ? cloudflareSettled.value
      : {
          summary: {
            source: "cloudflare" as const,
            status: "failed" as const,
            itemsCollected: 0,
            itemsExpected: cloudflareHosts.length,
            errors: [String(cloudflareSettled.reason)],
          },
          samples: [],
        };

  const psiOutcome =
    psiSettled.status === "fulfilled"
      ? psiSettled.value
      : {
          summary: {
            source: "psi" as const,
            status: "failed" as const,
            itemsCollected: 0,
            itemsExpected: psiTargets.length,
            errors: [String(psiSettled.reason)],
          },
          samples: [],
        };

  return {
    timestampSeconds: now.getTime() / 1000,
    sources: [
      gscOutcome.summary,
      bingOutcome.summary,
      cloudflareOutcome.summary,
      psiOutcome.summary,
    ],
    gsc: gscOutcome.samples,
    bing: bingOutcome.samples,
    cloudflare: cloudflareOutcome.samples,
    psi: psiOutcome.samples,
  };
}

export type WebInsightsActivities = typeof webInsightsActivities;

export const webInsightsActivities = {
  collectCloudflareR2Usage,
  async collectWebInsights(): Promise<WebInsightsRunReport> {
    const report = await collectAllWebInsights();
    recordWebInsightsMetrics(report);

    for (const source of report.sources) {
      jsonLog(
        source.status === "failed" || source.status === "partial"
          ? "warning"
          : "info",
        `Web insights collection: ${source.source}`,
        {
          source: source.source,
          status: source.status,
          itemsCollected: source.itemsCollected,
          itemsExpected: source.itemsExpected,
          errorCount: source.errors.length,
          errors: source.errors,
        },
      );
    }

    const unregisteredSitemaps = report.gsc
      .filter((sample) => sample.sitemapsSubmitted === 0)
      .map((sample) => sample.site);
    if (unregisteredSitemaps.length > 0) {
      jsonLog(
        "info",
        "GSC domains with 0 registered sitemaps (read-only notice)",
        {
          sites: unregisteredSitemaps,
        },
      );
    }

    return report;
  },
};
