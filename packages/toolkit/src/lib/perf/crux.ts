import { z } from "zod";
import { redactApiKey } from "./psi.ts";

export type CruxFormFactor = "PHONE" | "DESKTOP" | "TABLET";
export type CwvRating = "GOOD" | "NEEDS_IMPROVEMENT" | "POOR";

export const CWV_METRIC_KEYS = [
  "largest_contentful_paint",
  "interaction_to_next_paint",
  "cumulative_layout_shift",
  "first_contentful_paint",
  "experimental_time_to_first_byte",
] as const;

export type CwvMetricKey = (typeof CWV_METRIC_KEYS)[number];

type MetricMetadata = {
  shortName: string;
  unit: string;
  goodMax: number;
  poorMin: number;
};

export const CWV_THRESHOLDS: Record<CwvMetricKey, MetricMetadata> = {
  largest_contentful_paint: {
    shortName: "LCP",
    unit: "ms",
    goodMax: 2500,
    poorMin: 4000,
  },
  interaction_to_next_paint: {
    shortName: "INP",
    unit: "ms",
    goodMax: 200,
    poorMin: 500,
  },
  cumulative_layout_shift: {
    shortName: "CLS",
    unit: "",
    goodMax: 0.1,
    poorMin: 0.25,
  },
  first_contentful_paint: {
    shortName: "FCP",
    unit: "ms",
    goodMax: 1800,
    poorMin: 3000,
  },
  experimental_time_to_first_byte: {
    shortName: "TTFB",
    unit: "ms",
    goodMax: 800,
    poorMin: 1800,
  },
};

export type CruxCollectionPeriod = { firstDate: string; lastDate: string };

export type CruxMetricSummary = {
  key: CwvMetricKey;
  shortName: string;
  unit: string;
  p75: number | null;
  rating: CwvRating | null;
  histogram: {
    good: number | null;
    needsImprovement: number | null;
    poor: number | null;
  };
};

export type CruxRecordNotFound = {
  found: false;
  reason: "insufficient_data";
  requestedTarget: string;
  formFactor: CruxFormFactor | null;
  usedOriginFallback: boolean;
  fallbackOrigin: string | null;
  message: string;
};

export type CruxRecordFound = {
  found: true;
  requestedTarget: string;
  resolvedTarget: string;
  targetType: "url" | "origin";
  formFactor: CruxFormFactor | null;
  usedOriginFallback: boolean;
  collectionPeriod: CruxCollectionPeriod | null;
  metrics: Partial<Record<CwvMetricKey, CruxMetricSummary>>;
};

export type CruxRecordResult = CruxRecordFound | CruxRecordNotFound;

export type CruxHistoryMetricSummary = {
  key: CwvMetricKey;
  shortName: string;
  unit: string;
  latest: number | null;
  latestRating: CwvRating | null;
  fourWeekDelta: number | null;
  min: number | null;
  max: number | null;
  p75s: (number | null)[];
};

export type CruxHistoryFound = {
  found: true;
  requestedTarget: string;
  resolvedTarget: string;
  targetType: "url" | "origin";
  formFactor: CruxFormFactor | null;
  usedOriginFallback: boolean;
  weeks: number;
  collectionPeriods: CruxCollectionPeriod[];
  metrics: Partial<Record<CwvMetricKey, CruxHistoryMetricSummary>>;
};

export type CruxHistoryResult = CruxHistoryFound | CruxRecordNotFound;

export type QueryCruxOptions = {
  url?: string | undefined;
  origin?: string | undefined;
  formFactor?: CruxFormFactor | undefined;
  fallbackOrigin?: boolean | undefined;
  apiKey: string;
  fetchImpl?: typeof fetch | undefined;
};

export type QueryCruxHistoryOptions = QueryCruxOptions & {
  weeks?: number | undefined;
};

const CRUX_RECORD_URL =
  "https://chromeuxreport.googleapis.com/v1/records:queryRecord";
const CRUX_HISTORY_URL =
  "https://chromeuxreport.googleapis.com/v1/records:queryHistoryRecord";

const NumericValueSchema = z
  .union([z.number(), z.string()])
  .nullable()
  .optional()
  .transform((val): number | null => {
    if (val === undefined || val === null) return null;
    const parsed = typeof val === "number" ? val : Number(val);
    return Number.isFinite(parsed) ? parsed : null;
  });

const DateSchema = z.object({
  year: z.number(),
  month: z.number(),
  day: z.number(),
});

const CollectionPeriodSchema = z.object({
  firstDate: DateSchema,
  lastDate: DateSchema,
});

const RecordMetricSchema = z.object({
  histogram: z.array(z.object({ density: NumericValueSchema })).optional(),
  percentiles: z.object({ p75: NumericValueSchema }).optional(),
});

const CruxKeySchema = z.object({
  url: z.string().optional(),
  origin: z.string().optional(),
  formFactor: z.string().optional(),
});

const CruxRecordResponseSchema = z.object({
  record: z.object({
    key: CruxKeySchema,
    metrics: z.record(z.string(), RecordMetricSchema).optional(),
    collectionPeriod: CollectionPeriodSchema.optional(),
  }),
});

const HistoryMetricSchema = z.object({
  percentilesTimeseries: z
    .object({ p75s: z.array(NumericValueSchema).optional() })
    .optional(),
});

const CruxHistoryResponseSchema = z.object({
  record: z.object({
    key: CruxKeySchema,
    metrics: z.record(z.string(), HistoryMetricSchema).optional(),
    collectionPeriods: z.array(CollectionPeriodSchema).optional(),
  }),
});

const GoogleErrorSchema = z.object({
  error: z.object({ message: z.string().optional() }).optional(),
});

/** Compute Google CWV rating (`GOOD` / `NEEDS_IMPROVEMENT` / `POOR`). */
export function rateCwvMetric(
  metricKey: CwvMetricKey,
  value: number,
): CwvRating {
  const threshold = CWV_THRESHOLDS[metricKey];
  if (value <= threshold.goodMax) return "GOOD";
  if (value <= threshold.poorMin) return "NEEDS_IMPROVEMENT";
  return "POOR";
}

function formatCruxDate(date: z.infer<typeof DateSchema>): string {
  return `${String(date.year).padStart(4, "0")}-${String(date.month).padStart(2, "0")}-${String(date.day).padStart(2, "0")}`;
}

function formatPeriod(
  period: z.infer<typeof CollectionPeriodSchema>,
): CruxCollectionPeriod {
  return {
    firstDate: formatCruxDate(period.firstDate),
    lastDate: formatCruxDate(period.lastDate),
  };
}

function parseErrorMessage(bodyText: string, apiKey: string): string {
  let message = bodyText.trim();
  try {
    const parsed = GoogleErrorSchema.safeParse(JSON.parse(bodyText));
    if (parsed.success && parsed.data.error?.message !== undefined) {
      message = parsed.data.error.message;
    }
  } catch {
    // Non-JSON body; preserve text.
  }
  return redactApiKey(message, apiKey);
}

type PostCruxOutcome =
  | { found: true; json: unknown }
  | { found: false; errorText: string };

async function postCrux(
  endpointUrl: string,
  payload: Record<string, unknown>,
  apiKey: string,
  fetchImpl: typeof fetch,
): Promise<PostCruxOutcome> {
  const url = `${endpointUrl}?key=${encodeURIComponent(apiKey)}`;
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(payload),
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(
      `CrUX API request failed: ${redactApiKey(message, apiKey)}`,
      { cause: error },
    );
  }

  if (response.status === 404) {
    return {
      found: false,
      errorText: parseErrorMessage(await response.text(), apiKey),
    };
  }

  if (!response.ok) {
    const detail = parseErrorMessage(await response.text(), apiKey);
    throw new Error(
      `CrUX API failed (HTTP ${String(response.status)})${detail.length > 0 ? `: ${detail}` : ""}`,
    );
  }

  return { found: true, json: await response.json() };
}

function buildRequestBody(
  target: { url?: string; origin?: string },
  formFactor: CruxFormFactor | undefined,
): Record<string, unknown> {
  const body: Record<string, unknown> = { metrics: [...CWV_METRIC_KEYS] };
  if (target.url !== undefined) body["url"] = target.url;
  else if (target.origin !== undefined) body["origin"] = target.origin;
  if (formFactor !== undefined) body["formFactor"] = formFactor;
  return body;
}

async function queryWithOptionalFallback(
  endpointUrl: string,
  options: QueryCruxOptions,
): Promise<
  | {
      found: true;
      json: unknown;
      requestedTarget: string;
      usedOriginFallback: boolean;
    }
  | { found: false; notFound: CruxRecordNotFound }
> {
  if (options.url === undefined && options.origin === undefined) {
    throw new Error("CrUX query requires either `url` or `origin`.");
  }
  const fetchImpl = options.fetchImpl ?? fetch;
  const requestedTarget = options.url ?? options.origin ?? "";
  const fallbackOrigin =
    options.url === undefined ? null : new URL(options.url).origin;
  const initialBody =
    options.url === undefined
      ? buildRequestBody({ origin: requestedTarget }, options.formFactor)
      : buildRequestBody({ url: options.url }, options.formFactor);

  let outcome = await postCrux(
    endpointUrl,
    initialBody,
    options.apiKey,
    fetchImpl,
  );
  let usedOriginFallback = false;

  const shouldFallback =
    fallbackOrigin !== null && options.fallbackOrigin === true;
  if (shouldFallback && !outcome.found) {
    usedOriginFallback = true;
    const retryBody = buildRequestBody(
      { origin: fallbackOrigin },
      options.formFactor,
    );
    outcome = await postCrux(endpointUrl, retryBody, options.apiKey, fetchImpl);
  }

  if (!outcome.found) {
    return {
      found: false,
      notFound: {
        found: false,
        reason: "insufficient_data",
        requestedTarget,
        formFactor: options.formFactor ?? null,
        usedOriginFallback,
        fallbackOrigin: usedOriginFallback ? fallbackOrigin : null,
        message:
          outcome.errorText.length > 0
            ? outcome.errorText
            : "Chrome UX Report data not found (insufficient traffic).",
      },
    };
  }

  return {
    found: true,
    json: outcome.json,
    requestedTarget,
    usedOriginFallback,
  };
}

function buildRecordMetrics(
  rawMetrics: Record<string, z.infer<typeof RecordMetricSchema>>,
): Partial<Record<CwvMetricKey, CruxMetricSummary>> {
  const metrics: Partial<Record<CwvMetricKey, CruxMetricSummary>> = {};
  for (const key of CWV_METRIC_KEYS) {
    const raw = rawMetrics[key];
    if (raw === undefined) continue;
    const meta = CWV_THRESHOLDS[key];
    const p75 = raw.percentiles?.p75 ?? null;
    const bins = raw.histogram ?? [];
    metrics[key] = {
      key,
      shortName: meta.shortName,
      unit: meta.unit,
      p75,
      rating: p75 === null ? null : rateCwvMetric(key, p75),
      histogram: {
        good: bins[0]?.density ?? null,
        needsImprovement: bins[1]?.density ?? null,
        poor: bins[2]?.density ?? null,
      },
    };
  }
  return metrics;
}

function resolveKeyTarget(
  key: z.infer<typeof CruxKeySchema>,
  fallback: string,
): { resolvedTarget: string; targetType: "url" | "origin" } {
  return key.url === undefined
    ? { resolvedTarget: key.origin ?? fallback, targetType: "origin" }
    : { resolvedTarget: key.url, targetType: "url" };
}

export async function queryCruxRecord(
  options: QueryCruxOptions,
): Promise<CruxRecordResult> {
  const queried = await queryWithOptionalFallback(CRUX_RECORD_URL, options);
  if (!queried.found) return queried.notFound;

  const parsed = CruxRecordResponseSchema.parse(queried.json);
  const { resolvedTarget, targetType } = resolveKeyTarget(
    parsed.record.key,
    queried.requestedTarget,
  );
  const collectionPeriod =
    parsed.record.collectionPeriod === undefined
      ? null
      : formatPeriod(parsed.record.collectionPeriod);

  return {
    found: true,
    requestedTarget: queried.requestedTarget,
    resolvedTarget,
    targetType,
    formFactor: options.formFactor ?? null,
    usedOriginFallback: queried.usedOriginFallback,
    collectionPeriod,
    metrics: buildRecordMetrics(parsed.record.metrics ?? {}),
  };
}

function summarizeSeries(
  key: CwvMetricKey,
  series: (number | null)[],
): CruxHistoryMetricSummary {
  const meta = CWV_THRESHOLDS[key];
  const valid: number[] = [];
  for (const val of series) {
    if (val !== null) valid.push(val);
  }
  const latest = series.at(-1) ?? null;
  const fourWeeksAgo = series.length >= 5 ? (series.at(-5) ?? null) : null;
  const fourWeekDelta =
    latest === null || fourWeeksAgo === null
      ? null
      : Number((latest - fourWeeksAgo).toFixed(4));

  return {
    key,
    shortName: meta.shortName,
    unit: meta.unit,
    latest,
    latestRating: latest === null ? null : rateCwvMetric(key, latest),
    fourWeekDelta,
    min: valid.length > 0 ? Math.min(...valid) : null,
    max: valid.length > 0 ? Math.max(...valid) : null,
    p75s: series,
  };
}

export async function queryCruxHistory(
  options: QueryCruxHistoryOptions,
): Promise<CruxHistoryResult> {
  const weeks = options.weeks ?? 25;
  const queried = await queryWithOptionalFallback(CRUX_HISTORY_URL, options);
  if (!queried.found) return queried.notFound;

  const parsed = CruxHistoryResponseSchema.parse(queried.json);
  const allPeriods = (parsed.record.collectionPeriods ?? []).map((period) =>
    formatPeriod(period),
  );
  const collectionPeriods = allPeriods.slice(
    Math.max(0, allPeriods.length - weeks),
  );

  const rawMetrics = parsed.record.metrics ?? {};
  const metrics: Partial<Record<CwvMetricKey, CruxHistoryMetricSummary>> = {};
  for (const key of CWV_METRIC_KEYS) {
    const p75s = rawMetrics[key]?.percentilesTimeseries?.p75s;
    if (p75s === undefined) continue;
    metrics[key] = summarizeSeries(
      key,
      p75s.slice(Math.max(0, p75s.length - weeks)),
    );
  }

  const { resolvedTarget, targetType } = resolveKeyTarget(
    parsed.record.key,
    queried.requestedTarget,
  );

  return {
    found: true,
    requestedTarget: queried.requestedTarget,
    resolvedTarget,
    targetType,
    formFactor: options.formFactor ?? null,
    usedOriginFallback: queried.usedOriginFallback,
    weeks: collectionPeriods.length,
    collectionPeriods,
    metrics,
  };
}
