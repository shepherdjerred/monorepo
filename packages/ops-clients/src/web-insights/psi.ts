import { z } from "zod";

export const PSI_CATEGORIES = [
  "performance",
  "accessibility",
  "best-practices",
  "seo",
] as const;

export type PsiCategory = (typeof PSI_CATEGORIES)[number];
export type PsiStrategy = "mobile" | "desktop";

export type LighthouseScores = Partial<Record<PsiCategory, number>>;

export type LabMetric = {
  id: string;
  title: string;
  numericValue: number | null;
  numericUnit: string | null;
  displayValue: string | null;
  score: number | null;
};

export type LabMetrics = {
  fcp: LabMetric | null;
  lcp: LabMetric | null;
  tbt: LabMetric | null;
  cls: LabMetric | null;
  si: LabMetric | null;
};

export type AuditOpportunity = {
  id: string;
  title: string;
  score: number | null;
  displayValue: string | null;
  savingsMs: number | null;
  savingsBytes: number | null;
  description: string | null;
};

export type LoadingExperienceMetric = {
  percentile: number | null;
  category: string | null;
  distributions: {
    min?: number | undefined;
    max?: number | undefined;
    proportion: number;
  }[];
};

export type LoadingExperienceSummary = {
  id: string | null;
  overallCategory: string | null;
  originFallback: boolean;
  metrics: Record<string, LoadingExperienceMetric>;
};

export type LighthouseReportSummary = {
  requestedUrl: string;
  finalUrl: string;
  fetchTime: string | null;
  strategy: PsiStrategy;
  scores: LighthouseScores;
  metrics: LabMetrics;
  opportunities: AuditOpportunity[];
};

export type PsiResult = LighthouseReportSummary & {
  loadingExperience: LoadingExperienceSummary | null;
  originLoadingExperience: LoadingExperienceSummary | null;
};

export type RunPsiOptions = {
  apiKey: string;
  strategy?: PsiStrategy | undefined;
  categories?: readonly PsiCategory[] | undefined;
  fetchImpl?: typeof fetch | undefined;
};

const PSI_ENDPOINT =
  "https://www.googleapis.com/pagespeedonline/v5/runPagespeed";

const LighthouseCategorySchema = z.object({
  id: z.string().optional(),
  title: z.string().optional(),
  score: z.number().nullable().optional(),
});

const LighthouseAuditDetailsSchema = z
  .object({
    type: z.string().optional(),
    overallSavingsMs: z.number().optional(),
    overallSavingsBytes: z.number().optional(),
  })
  .loose();

const LighthouseAuditSchema = z.object({
  id: z.string().optional(),
  title: z.string().optional(),
  description: z.string().optional(),
  score: z.number().nullable().optional(),
  scoreDisplayMode: z.string().optional(),
  numericValue: z.number().optional(),
  numericUnit: z.string().optional(),
  displayValue: z.string().optional(),
  metricSavings: z.record(z.string(), z.number().optional()).optional(),
  details: LighthouseAuditDetailsSchema.optional(),
});

const LighthouseResultSchema = z.object({
  requestedUrl: z.string().optional(),
  finalUrl: z.string().optional(),
  finalDisplayedUrl: z.string().optional(),
  fetchTime: z.string().optional(),
  categories: z.record(z.string(), LighthouseCategorySchema).optional(),
  audits: z.record(z.string(), LighthouseAuditSchema).optional(),
});

const LoadingExperienceDistributionSchema = z.object({
  min: z.number().optional(),
  max: z.number().optional(),
  proportion: z.number(),
});

const LoadingExperienceMetricSchema = z.object({
  percentile: z.number().optional(),
  category: z.string().optional(),
  distributions: z.array(LoadingExperienceDistributionSchema).optional(),
});

const LoadingExperienceSchema = z.object({
  id: z.string().optional(),
  overall_category: z.string().optional(),
  origin_fallback: z.boolean().optional(),
  metrics: z.record(z.string(), LoadingExperienceMetricSchema).optional(),
});

const PsiApiResponseSchema = z.object({
  id: z.string().optional(),
  loadingExperience: LoadingExperienceSchema.optional(),
  originLoadingExperience: LoadingExperienceSchema.optional(),
  lighthouseResult: LighthouseResultSchema,
});

const GoogleApiErrorSchema = z.object({
  error: z
    .object({
      code: z.number().optional(),
      message: z.string().optional(),
      status: z.string().optional(),
    })
    .optional(),
});

type ParsedAudit = z.infer<typeof LighthouseAuditSchema>;

const NON_ACTIONABLE_MODES = new Set([
  "informative",
  "manual",
  "notApplicable",
]);

const LAB_METRIC_IDS = new Set([
  "first-contentful-paint",
  "largest-contentful-paint",
  "total-blocking-time",
  "cumulative-layout-shift",
  "speed-index",
]);

/** Redact an API key and any `key=...` query parameter from error messages. */
export function redactApiKey(text: string, apiKey: string): string {
  let sanitized = text.replaceAll(/([?&]key=)[^&\s"']+/giu, "$1[REDACTED]");
  sanitized = sanitized.replaceAll(/\bkey=[^&\s"']+/giu, "key=[REDACTED]");
  if (apiKey.length > 0) {
    sanitized = sanitized.replaceAll(apiKey, "[REDACTED]");
    const encoded = encodeURIComponent(apiKey);
    if (encoded !== apiKey) {
      sanitized = sanitized.replaceAll(encoded, "[REDACTED]");
    }
  }
  return sanitized;
}

function extractLabMetric(
  audits: Record<string, ParsedAudit>,
  id: string,
): LabMetric | null {
  const audit = audits[id];
  if (audit === undefined) return null;
  return {
    id,
    title: audit.title ?? id,
    numericValue: audit.numericValue ?? null,
    numericUnit: audit.numericUnit ?? null,
    displayValue: audit.displayValue ?? null,
    score: audit.score ?? null,
  };
}

function extractSavingsMs(audit: ParsedAudit): number | null {
  const overall = audit.details?.overallSavingsMs;
  if (typeof overall === "number" && Number.isFinite(overall) && overall > 0) {
    return Math.round(overall);
  }
  if (audit.metricSavings !== undefined) {
    const candidates: number[] = [];
    for (const key of ["LCP", "TBT", "FCP"]) {
      const value = audit.metricSavings[key];
      if (typeof value === "number" && Number.isFinite(value) && value > 0) {
        candidates.push(value);
      }
    }
    if (candidates.length > 0) {
      return Math.round(Math.max(...candidates));
    }
  }
  return null;
}

function extractSavingsBytes(audit: ParsedAudit): number | null {
  const bytes = audit.details?.overallSavingsBytes;
  return typeof bytes === "number" && Number.isFinite(bytes) && bytes > 0
    ? Math.round(bytes)
    : null;
}

function compareOpportunities(
  a: AuditOpportunity,
  b: AuditOpportunity,
): number {
  const aMs = a.savingsMs ?? -1;
  const bMs = b.savingsMs ?? -1;
  if (aMs !== bMs) return bMs - aMs;

  const aBytes = a.savingsBytes ?? -1;
  const bBytes = b.savingsBytes ?? -1;
  if (aBytes !== bBytes) return bBytes - aBytes;

  const aScore = a.score ?? 1;
  const bScore = b.score ?? 1;
  return aScore === bScore ? a.id.localeCompare(b.id) : aScore - bScore;
}

function extractOpportunities(
  audits: Record<string, ParsedAudit>,
): AuditOpportunity[] {
  const list: AuditOpportunity[] = [];
  for (const [key, audit] of Object.entries(audits)) {
    const id = audit.id ?? key;
    if (LAB_METRIC_IDS.has(id)) continue;
    if (
      audit.scoreDisplayMode !== undefined &&
      NON_ACTIONABLE_MODES.has(audit.scoreDisplayMode)
    ) {
      continue;
    }
    const savingsMs = extractSavingsMs(audit);
    const savingsBytes = extractSavingsBytes(audit);
    const score = audit.score ?? null;
    const isFailing = score !== null && score < 0.9;
    const hasSavings = savingsMs !== null || savingsBytes !== null;
    if (!isFailing && !hasSavings) continue;

    list.push({
      id,
      title: audit.title ?? id,
      score,
      displayValue: audit.displayValue ?? null,
      savingsMs,
      savingsBytes,
      description: audit.description ?? null,
    });
  }
  return list.sort(compareOpportunities).slice(0, 10);
}

function extractLoadingExperience(
  raw: z.infer<typeof LoadingExperienceSchema> | undefined,
): LoadingExperienceSummary | null {
  if (raw === undefined) return null;
  const metrics: Record<string, LoadingExperienceMetric> = {};
  if (raw.metrics !== undefined) {
    for (const [metricName, metric] of Object.entries(raw.metrics)) {
      metrics[metricName] = {
        percentile: metric.percentile ?? null,
        category: metric.category ?? null,
        distributions: (metric.distributions ?? []).map((dist) => ({
          min: dist.min,
          max: dist.max,
          proportion: dist.proportion,
        })),
      };
    }
  }
  return {
    id: raw.id ?? null,
    overallCategory: raw.overall_category ?? null,
    originFallback: raw.origin_fallback ?? false,
    metrics,
  };
}

/** Parse a raw Lighthouse JSON object into the shared toolkit perf summary. */
export function parseLighthouseReport(
  raw: unknown,
  fallbackUrl: string,
  strategy: PsiStrategy,
): LighthouseReportSummary {
  const parsed = LighthouseResultSchema.parse(raw);
  const scores: LighthouseScores = {};
  if (parsed.categories !== undefined) {
    for (const category of PSI_CATEGORIES) {
      const entry = parsed.categories[category];
      if (entry?.score !== undefined && entry.score !== null) {
        scores[category] = Math.round(entry.score * 100);
      }
    }
  }
  const audits = parsed.audits ?? {};
  return {
    requestedUrl: parsed.requestedUrl ?? fallbackUrl,
    finalUrl:
      parsed.finalDisplayedUrl ??
      parsed.finalUrl ??
      parsed.requestedUrl ??
      fallbackUrl,
    fetchTime: parsed.fetchTime ?? null,
    strategy,
    scores,
    metrics: {
      fcp: extractLabMetric(audits, "first-contentful-paint"),
      lcp: extractLabMetric(audits, "largest-contentful-paint"),
      tbt: extractLabMetric(audits, "total-blocking-time"),
      cls: extractLabMetric(audits, "cumulative-layout-shift"),
      si: extractLabMetric(audits, "speed-index"),
    },
    opportunities: extractOpportunities(audits),
  };
}

function formatHttpError(
  status: number,
  bodyText: string,
  apiKey: string,
): string {
  let detail = bodyText.trim();
  try {
    const parsed = GoogleApiErrorSchema.safeParse(JSON.parse(bodyText));
    if (parsed.success && parsed.data.error?.message !== undefined) {
      detail = parsed.data.error.message;
    }
  } catch {
    // Non-JSON response body; keep raw text.
  }
  const sanitized = redactApiKey(detail, apiKey);
  return `PageSpeed Insights API failed (HTTP ${String(status)})${sanitized.length > 0 ? `: ${sanitized}` : ""}`;
}

export async function runPageSpeedInsights(
  url: string,
  options: RunPsiOptions,
): Promise<PsiResult> {
  const strategy: PsiStrategy = options.strategy ?? "mobile";
  const categories =
    options.categories !== undefined && options.categories.length > 0
      ? options.categories
      : PSI_CATEGORIES;
  const fetchImpl = options.fetchImpl ?? fetch;

  const endpoint = new URL(PSI_ENDPOINT);
  endpoint.searchParams.set("url", url);
  endpoint.searchParams.set("strategy", strategy);
  endpoint.searchParams.set("key", options.apiKey);
  for (const category of categories) {
    endpoint.searchParams.append("category", category);
  }

  let response: Response;
  try {
    response = await fetchImpl(endpoint.toString(), {
      method: "GET",
      headers: { Accept: "application/json" },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `PageSpeed Insights request failed: ${redactApiKey(message, options.apiKey)}`,
      { cause: error },
    );
  }

  if (!response.ok) {
    const bodyText = await response.text();
    throw new Error(formatHttpError(response.status, bodyText, options.apiKey));
  }

  const rawJson: unknown = await response.json();
  const parsed = PsiApiResponseSchema.parse(rawJson);
  const summary = parseLighthouseReport(parsed.lighthouseResult, url, strategy);

  return {
    ...summary,
    loadingExperience: extractLoadingExperience(parsed.loadingExperience),
    originLoadingExperience: extractLoadingExperience(
      parsed.originLoadingExperience,
    ),
  };
}
