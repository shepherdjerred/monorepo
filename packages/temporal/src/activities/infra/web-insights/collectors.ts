import {
  BingWebmasterClient,
  sanitizeBingText,
} from "@shepherdjerred/ops-clients/web-insights/bing-client.ts";
import { EdgeClient } from "@shepherdjerred/ops-clients/web-insights/edge-client.ts";
import type { BotCategory } from "@shepherdjerred/ops-clients/web-insights/edge-bots.ts";
import { redactGscSecrets } from "@shepherdjerred/ops-clients/web-insights/gsc-auth.ts";
import {
  GscClient,
  resolveDateRange,
} from "@shepherdjerred/ops-clients/web-insights/gsc-client.ts";
import {
  PSI_CATEGORIES,
  redactApiKey,
  runPageSpeedInsights,
  type PsiCategory,
} from "@shepherdjerred/ops-clients/web-insights/psi.ts";
import {
  WEB_INSIGHTS_BOT_CATEGORIES,
  type BingSiteSample,
  type CloudflareBotSample,
  type GscSiteSample,
  type PsiSiteSample,
  type WebInsightsBingTarget,
  type WebInsightsBotCategory,
  type WebInsightsCloudflareHostTarget,
  type WebInsightsGscTarget,
  type WebInsightsPsiCategory,
  type WebInsightsPsiTarget,
  type WebInsightsSource,
  type WebInsightsSourceStatus,
  type WebInsightsSourceSummary,
} from "#shared/web-insights/types.ts";

const GSC_CONCURRENCY = 3;
const BING_CONCURRENCY = 3;
const CLOUDFLARE_CONCURRENCY = 4;
const PSI_CONCURRENCY = 2;
const DAY_MS = 86_400_000;

const BOT_CATEGORY_LABEL_MAP: Readonly<
  Record<BotCategory, WebInsightsBotCategory>
> = {
  "ai-search": "ai_search",
  "ai-training": "ai_training",
  search: "search_engine",
};

const PSI_CATEGORY_LABEL_MAP: Readonly<
  Record<PsiCategory, WebInsightsPsiCategory>
> = {
  performance: "performance",
  accessibility: "accessibility",
  "best-practices": "best_practices",
  seo: "seo",
};

export type CollectorOutcome<T> = {
  readonly summary: WebInsightsSourceSummary;
  readonly samples: readonly T[];
};

function skippedOutcome<T>(
  source: WebInsightsSource,
  itemsExpected: number,
  reason: string,
): CollectorOutcome<T> {
  return {
    summary: {
      source,
      status: "skipped",
      itemsCollected: 0,
      itemsExpected,
      errors: [reason],
    },
    samples: [],
  };
}

function summarizeStatus(
  itemsCollected: number,
  errors: readonly string[],
): WebInsightsSourceStatus {
  if (errors.length === 0) return "ok";
  return itemsCollected > 0 ? "partial" : "failed";
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function summarizeSiteOutcome<T>(input: {
  readonly source: WebInsightsSource;
  readonly targets: readonly { readonly site: string }[];
  readonly settled: readonly PromiseSettledResult<T>[];
  readonly sanitize: (message: string) => string;
}): CollectorOutcome<T> {
  const samples: T[] = [];
  const errors: string[] = [];
  for (const [index, outcome] of input.settled.entries()) {
    const site = input.targets[index]?.site ?? "unknown";
    if (outcome.status === "fulfilled") {
      samples.push(outcome.value);
    } else {
      errors.push(`${site}: ${input.sanitize(errorMessage(outcome.reason))}`);
    }
  }
  return {
    summary: {
      source: input.source,
      status: summarizeStatus(samples.length, errors),
      itemsCollected: samples.length,
      itemsExpected: input.targets.length,
      errors,
    },
    samples,
  };
}

function redactToken(text: string, token: string): string {
  return token.length === 0 || !text.includes(token)
    ? text
    : text.split(token).join("[REDACTED]");
}

async function runBoundedSettled<TItem, TResult>(
  items: readonly TItem[],
  concurrency: number,
  fn: (item: TItem) => Promise<TResult>,
): Promise<PromiseSettledResult<TResult>[]> {
  const results: PromiseSettledResult<TResult>[] = [];
  let next = 0;

  async function worker(): Promise<void> {
    for (;;) {
      const index = next;
      next += 1;
      const item = items[index];
      if (item === undefined) return;
      try {
        results[index] = { status: "fulfilled", value: await fn(item) };
      } catch (error) {
        results[index] = { status: "rejected", reason: error };
      }
    }
  }

  await Promise.all(
    Array.from(
      { length: Math.min(Math.max(1, concurrency), items.length) },
      worker,
    ),
  );
  return results;
}

export async function collectGscSource(input: {
  readonly targets: readonly WebInsightsGscTarget[];
  readonly serviceAccountJson: string | undefined;
  readonly now: Date;
  readonly fetchImpl: typeof fetch;
}): Promise<CollectorOutcome<GscSiteSample>> {
  const rawKey = input.serviceAccountJson?.trim() ?? "";
  if (rawKey.length === 0) {
    return skippedOutcome(
      "gsc",
      input.targets.length,
      "GSC_SERVICE_ACCOUNT_JSON not configured",
    );
  }

  const client = new GscClient({
    serviceAccountKey: rawKey,
    fetchImpl: input.fetchImpl,
    now: () => input.now,
  });
  const { startDate, endDate } = resolveDateRange({
    since: "7d",
    state: "final",
    now: input.now,
  });

  const settled = await runBoundedSettled(
    input.targets,
    GSC_CONCURRENCY,
    async (target): Promise<GscSiteSample> => {
      const [analytics, sitemaps] = await Promise.all([
        client.querySearchAnalytics(target.propertyUrl, {
          startDate,
          endDate,
          rowLimit: 1,
        }),
        client.listSitemaps(target.propertyUrl),
      ]);
      const totals = analytics.rows[0];
      return {
        site: target.site,
        clicks7d: totals?.clicks ?? 0,
        impressions7d: totals?.impressions ?? 0,
        sitemapsSubmitted: sitemaps.length,
      };
    },
  );

  return summarizeSiteOutcome({
    source: "gsc",
    targets: input.targets,
    settled,
    sanitize: (message) => redactGscSecrets(message, [rawKey]),
  });
}

export async function collectBingSource(input: {
  readonly targets: readonly WebInsightsBingTarget[];
  readonly apiKey: string | undefined;
  readonly fetchImpl: typeof fetch;
}): Promise<CollectorOutcome<BingSiteSample>> {
  const apiKey = input.apiKey?.trim() ?? "";
  if (apiKey.length === 0) {
    return skippedOutcome(
      "bing",
      input.targets.length,
      "BING_WEBMASTER_API_KEY not configured",
    );
  }

  const client = new BingWebmasterClient({
    apiKey,
    fetchImpl: input.fetchImpl,
  });

  const settled = await runBoundedSettled(
    input.targets,
    BING_CONCURRENCY,
    async (target): Promise<BingSiteSample> => {
      const stats = await client.getCrawlStats(target.siteUrl);
      const latest = stats
        .toSorted((a, b) => a.date.localeCompare(b.date))
        .at(-1);
      return {
        site: target.site,
        inIndex: latest?.inIndex ?? 0,
        crawlErrors: latest?.crawlErrors ?? 0,
      };
    },
  );

  return summarizeSiteOutcome({
    source: "bing",
    targets: input.targets,
    settled,
    sanitize: (message) => sanitizeBingText(message, apiKey),
  });
}

export async function collectCloudflareSource(input: {
  readonly targets: readonly WebInsightsCloudflareHostTarget[];
  readonly token: string | undefined;
  readonly now: Date;
  readonly fetchImpl: typeof fetch;
}): Promise<CollectorOutcome<CloudflareBotSample>> {
  const token = input.token?.trim() ?? "";
  if (token.length === 0) {
    return skippedOutcome(
      "cloudflare",
      input.targets.length,
      "CLOUDFLARE_API_TOKEN not configured",
    );
  }

  const client = new EdgeClient({
    token,
    fetch: (requestInput, init) => input.fetchImpl(requestInput, init),
  });

  let zonesByName: ReadonlyMap<string, string>;
  try {
    const zones = await client.listZones();
    zonesByName = new Map(zones.map((z) => [z.name.toLowerCase(), z.id]));
  } catch (error) {
    return {
      summary: {
        source: "cloudflare",
        status: "failed",
        itemsCollected: 0,
        itemsExpected: input.targets.length,
        errors: [redactToken(errorMessage(error), token)],
      },
      samples: [],
    };
  }

  const untilIso = input.now.toISOString();
  const sinceIso = new Date(input.now.getTime() - DAY_MS).toISOString();

  const settled = await runBoundedSettled(
    input.targets,
    CLOUDFLARE_CONCURRENCY,
    async (target): Promise<readonly CloudflareBotSample[]> => {
      const zoneId = zonesByName.get(target.zone.toLowerCase());
      if (zoneId === undefined) {
        throw new Error(`Cloudflare zone "${target.zone}" not found`);
      }
      const traffic = await client.getBotTraffic(zoneId, {
        sinceIso,
        untilIso,
        host: target.host,
        category: "all",
        includePaths: false,
        limit: 200,
      });

      const totals = new Map<
        WebInsightsBotCategory,
        { requests: number; status5xx: number }
      >(
        WEB_INSIGHTS_BOT_CATEGORIES.map((category) => [
          category,
          { requests: 0, status5xx: 0 },
        ]),
      );

      for (const entry of traffic.entries) {
        if (entry.category === "other") continue;
        const mappedCategory = BOT_CATEGORY_LABEL_MAP[entry.category];
        const bucket = totals.get(mappedCategory);
        if (bucket === undefined) continue;
        bucket.requests += entry.requests;
        if (entry.status >= 500 && entry.status < 600) {
          bucket.status5xx += entry.requests;
        }
      }

      return WEB_INSIGHTS_BOT_CATEGORIES.map((botCategory) => {
        const bucket = totals.get(botCategory) ?? { requests: 0, status5xx: 0 };
        return {
          host: target.host,
          botCategory,
          requests24h: bucket.requests,
          status5xx24h: bucket.status5xx,
          errorRate24h:
            bucket.requests > 0 ? bucket.status5xx / bucket.requests : 0,
        };
      });
    },
  );

  const samples: CloudflareBotSample[] = [];
  const errors: string[] = [];
  let hostsCollected = 0;
  for (const [index, outcome] of settled.entries()) {
    const host = input.targets[index]?.host ?? "unknown";
    if (outcome.status === "fulfilled") {
      hostsCollected += 1;
      samples.push(...outcome.value);
    } else {
      errors.push(
        `${host}: ${redactToken(errorMessage(outcome.reason), token)}`,
      );
    }
  }

  return {
    summary: {
      source: "cloudflare",
      status: summarizeStatus(hostsCollected, errors),
      itemsCollected: hostsCollected,
      itemsExpected: input.targets.length,
      errors,
    },
    samples,
  };
}

export async function collectPsiSource(input: {
  readonly targets: readonly WebInsightsPsiTarget[];
  readonly apiKey: string | undefined;
  readonly fetchImpl: typeof fetch;
}): Promise<CollectorOutcome<PsiSiteSample>> {
  const apiKey = input.apiKey?.trim() ?? "";
  if (apiKey.length === 0) {
    return skippedOutcome(
      "psi",
      input.targets.length,
      "GOOGLE_WEB_INSIGHTS_API_KEY not configured",
    );
  }

  const settled = await runBoundedSettled(
    input.targets,
    PSI_CONCURRENCY,
    async (target): Promise<PsiSiteSample> => {
      const result = await runPageSpeedInsights(target.url, {
        apiKey,
        strategy: target.strategy,
        fetchImpl: input.fetchImpl,
      });
      const scores: Partial<Record<WebInsightsPsiCategory, number>> = {};
      for (const rawCategory of PSI_CATEGORIES) {
        const score = result.scores[rawCategory];
        if (typeof score === "number") {
          scores[PSI_CATEGORY_LABEL_MAP[rawCategory]] = score;
        }
      }
      return { site: target.site, url: target.url, scores };
    },
  );

  return summarizeSiteOutcome({
    source: "psi",
    targets: input.targets,
    settled,
    sanitize: (message) => redactApiKey(message, apiKey),
  });
}
