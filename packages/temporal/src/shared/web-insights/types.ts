import { z } from "zod/v4";

const HOSTNAME_RE = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/u;

export const WebInsightsSourceSchema = z.enum([
  "gsc",
  "bing",
  "cloudflare",
  "psi",
]);
export type WebInsightsSource = z.infer<typeof WebInsightsSourceSchema>;

export const WebInsightsBotCategorySchema = z.enum([
  "ai_search",
  "ai_training",
  "search_engine",
]);
export type WebInsightsBotCategory = z.infer<
  typeof WebInsightsBotCategorySchema
>;

export const WEB_INSIGHTS_BOT_CATEGORIES: readonly WebInsightsBotCategory[] =
  WebInsightsBotCategorySchema.options;

export const WebInsightsPsiCategorySchema = z.enum([
  "performance",
  "accessibility",
  "best_practices",
  "seo",
]);
export type WebInsightsPsiCategory = z.infer<
  typeof WebInsightsPsiCategorySchema
>;

export const WebInsightsGscTargetSchema = z.strictObject({
  /** Bare domain label used as `site` on GSC Prometheus gauges. */
  site: z.string().regex(HOSTNAME_RE),
  /** Verified GSC property identifier (`sc-domain:<site>`). */
  propertyUrl: z.string().min(1),
});
export type WebInsightsGscTarget = z.infer<typeof WebInsightsGscTargetSchema>;

export const WebInsightsBingTargetSchema = z.strictObject({
  /** Bare domain label used as `site` on Bing Prometheus gauges. */
  site: z.string().regex(HOSTNAME_RE),
  /** Verified Bing Webmaster Tools site URL (`https://<site>/`). */
  siteUrl: z.url(),
});
export type WebInsightsBingTarget = z.infer<typeof WebInsightsBingTargetSchema>;

export const WebInsightsCloudflareHostTargetSchema = z.strictObject({
  /** Public hostname queried for Cloudflare bot traffic (`host` label). */
  host: z.string().regex(HOSTNAME_RE),
  /** Owning Cloudflare zone name. */
  zone: z.string().regex(HOSTNAME_RE),
});
export type WebInsightsCloudflareHostTarget = z.infer<
  typeof WebInsightsCloudflareHostTargetSchema
>;

export const WebInsightsPsiTargetSchema = z.strictObject({
  /** Hostname label used as `site` on `web_insights_psi_score`. */
  site: z.string().regex(HOSTNAME_RE),
  /** Flagship URL audited via Google PageSpeed Insights. */
  url: z.url(),
  strategy: z.enum(["mobile", "desktop"]),
});
export type WebInsightsPsiTarget = z.infer<typeof WebInsightsPsiTargetSchema>;

export type GscSiteSample = {
  readonly site: string;
  readonly clicks7d: number;
  readonly impressions7d: number;
  readonly sitemapsSubmitted: number;
};

export type BingSiteSample = {
  readonly site: string;
  readonly inIndex: number;
  readonly crawlErrors: number;
};

export type CloudflareBotSample = {
  readonly host: string;
  readonly botCategory: WebInsightsBotCategory;
  readonly requests24h: number;
  readonly status5xx24h: number;
  readonly errorRate24h: number;
};

export type PsiSiteSample = {
  readonly site: string;
  readonly url: string;
  readonly scores: Partial<Record<WebInsightsPsiCategory, number>>;
};

export type WebInsightsSourceStatus = "ok" | "partial" | "skipped" | "failed";

export type WebInsightsSourceSummary = {
  readonly source: WebInsightsSource;
  readonly status: WebInsightsSourceStatus;
  readonly itemsCollected: number;
  readonly itemsExpected: number;
  readonly errors: readonly string[];
};

export type WebInsightsRunReport = {
  readonly timestampSeconds: number;
  readonly sources: readonly WebInsightsSourceSummary[];
  readonly gsc: readonly GscSiteSample[];
  readonly bing: readonly BingSiteSample[];
  readonly cloudflare: readonly CloudflareBotSample[];
  readonly psi: readonly PsiSiteSample[];
};
