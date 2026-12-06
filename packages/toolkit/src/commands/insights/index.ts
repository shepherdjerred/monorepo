import { createAnalyticsClient } from "#handlers/analytics/client.ts";
import { BingWebmasterClient } from "@shepherdjerred/ops-clients/web-insights/bing-client.ts";
import { resolveCredentials } from "#lib/credentials.ts";
import { EdgeClient } from "@shepherdjerred/ops-clients/web-insights/edge-client.ts";
import { GscClient } from "@shepherdjerred/ops-clients/web-insights/gsc-client.ts";
import { formatInsightsReportMarkdown } from "#lib/web-insights/report-format.ts";
import { buildInsightsReport } from "#lib/web-insights/report.ts";
import type {
  AnalyticsReportClient,
  BuildInsightsReportDeps,
  InsightsReport,
} from "#lib/web-insights/report-types.ts";

export type InsightsReportCommandOptions = {
  readonly site: string;
  readonly days: number;
  readonly skipSeo: boolean;
  readonly analyticsUrl?: string | undefined;
  readonly json: boolean;
};

async function tryResolveCredential(
  name: string,
): Promise<{ value: string | undefined; reason: string | undefined }> {
  const existing = Bun.env[name]?.trim();
  if (existing !== undefined && existing.length > 0) {
    return { value: existing, reason: undefined };
  }
  try {
    await resolveCredentials([name]);
    const resolved = Bun.env[name]?.trim();
    return resolved !== undefined && resolved.length > 0
      ? { value: resolved, reason: undefined }
      : { value: undefined, reason: `${name} is not set` };
  } catch (error) {
    return {
      value: undefined,
      reason: `Failed to resolve ${name}: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
}

function buildDefaultAnalyticsClient(
  analyticsUrl?: string,
): AnalyticsReportClient {
  const trpc = createAnalyticsClient(analyticsUrl);
  return {
    listSites: async () => {
      const response = await trpc.sites.query();
      return response.sites;
    },
    getOverview: (days) => trpc.overview.query({ days, stage: "prod" }),
    getAiReferrals: (siteKey, days) =>
      trpc.aiReferrals.query({ siteKey, days, stage: "prod", limit: 10 }),
  };
}

function tryInstantiateClient<T>(
  cred: { value: string | undefined; reason: string | undefined },
  factory: (value: string) => T,
): { client: T | undefined; reason: string | undefined } {
  if (cred.value === undefined) {
    return { client: undefined, reason: cred.reason };
  }
  try {
    return { client: factory(cred.value), reason: undefined };
  } catch (error) {
    return {
      client: undefined,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

async function resolveDefaultDeps(
  analyticsUrl?: string,
): Promise<BuildInsightsReportDeps> {
  const [gscCred, bingCred, cfCred] = await Promise.all([
    tryResolveCredential("GSC_SERVICE_ACCOUNT_JSON"),
    tryResolveCredential("BING_WEBMASTER_API_KEY"),
    tryResolveCredential("CF_API_TOKEN"),
  ]);

  const gscRes = tryInstantiateClient(
    gscCred,
    (serviceAccountKey) => new GscClient({ serviceAccountKey }),
  );
  const bingRes = tryInstantiateClient(
    bingCred,
    (apiKey) => new BingWebmasterClient({ apiKey }),
  );
  const edgeRes = tryInstantiateClient(
    cfCred,
    (token) => new EdgeClient({ token }),
  );

  return {
    gsc: gscRes.client,
    gscUnavailableReason: gscRes.reason,
    bing: bingRes.client,
    bingUnavailableReason: bingRes.reason,
    edge: edgeRes.client,
    edgeUnavailableReason: edgeRes.reason,
    analytics: buildDefaultAnalyticsClient(analyticsUrl),
  };
}

export async function insightsReportCommand(
  options: InsightsReportCommandOptions,
  deps?: BuildInsightsReportDeps,
): Promise<InsightsReport> {
  const resolvedDeps = deps ?? (await resolveDefaultDeps(options.analyticsUrl));
  const report = await buildInsightsReport(
    {
      site: options.site,
      days: options.days,
      skipSeo: options.skipSeo,
    },
    resolvedDeps,
  );

  console.log(
    options.json
      ? JSON.stringify(report, null, 2)
      : formatInsightsReportMarkdown(report),
  );
  return report;
}
