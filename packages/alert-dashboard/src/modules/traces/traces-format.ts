import { Temporal } from "@js-temporal/polyfill";
import {
  type TraceRange,
  type TraceSource,
  type TraceStatusFilter,
  type TracesSearchQuery,
} from "@shepherdjerred/llm-observability/llm-traces";

import { tracesSearch } from "#client/routes/search.ts";
import { age } from "#client/time.ts";

export const TEMPO_RANGES: readonly TraceRange[] = [
  "1h",
  "6h",
  "24h",
  "7d",
  "30d",
];

export const ARCHIVE_RANGES: readonly TraceRange[] = [
  "24h",
  "7d",
  "30d",
  "90d",
  "365d",
];

const usdPrecise = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 4,
});

const intFormat = new Intl.NumberFormat("en-US");

export function formatUsdTrace(value: number | null): string {
  if (value === null || !Number.isFinite(value)) {
    return "—";
  }
  if (value === 0) {
    return "$0.00";
  }
  return value > 0 && value < 0.0001 ? "<$0.0001" : usdPrecise.format(value);
}

export function formatTokenInt(value: number | null): string {
  return value === null || !Number.isFinite(value)
    ? "—"
    : intFormat.format(Math.round(value));
}

export function epochMsToIso(epochMs: number): string {
  return Temporal.Instant.fromEpochMilliseconds(Math.round(epochMs)).toString();
}

export function formatShortTimestamp(epochMs: number): string {
  const zdt = Temporal.Instant.fromEpochMilliseconds(
    Math.round(epochMs),
  ).toZonedDateTimeISO(Temporal.Now.timeZoneId());
  return zdt.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function ageFromEpochMs(epochMs: number | null): string {
  return epochMs === null || !Number.isFinite(epochMs)
    ? "never"
    : age(epochMsToIso(epochMs));
}

export function prettyPrintJson(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return raw;
  }
}

export function withUniqueKeys<T>(
  items: readonly T[],
  baseKey: (item: T) => string,
): readonly { readonly key: string; readonly item: T }[] {
  const seen = new Map<string, number>();
  return items.map((item) => {
    const base = baseKey(item);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return { key: count === 0 ? base : `${base}#${String(count)}`, item };
  });
}

function nonEmpty(value: string | undefined): string | undefined {
  const val = value?.trim();
  return val === undefined || val === "" ? undefined : val;
}

/** The source and search query for the URL's search (`tracesSearch`). */
export function parseTracesUrlState(search: Record<string, unknown>): {
  readonly source: TraceSource;
  readonly query: TracesSearchQuery;
} {
  const params = tracesSearch(search);
  const rawRange = params.range;
  const rawSource = params.source;
  const source: TraceSource =
    rawSource === "archive" || rawRange === "90d" || rawRange === "365d"
      ? "archive"
      : "tempo";

  const defaultRange: TraceRange = source === "archive" ? "365d" : "24h";
  let range: TraceRange = rawRange ?? defaultRange;
  if (source === "tempo" && (range === "90d" || range === "365d")) {
    range = "30d";
  }
  if (source === "archive" && (range === "1h" || range === "6h")) {
    range = "24h";
  }

  const status: TraceStatusFilter = params.status ?? "all";

  const service = nonEmpty(params.service);
  const workload = nonEmpty(params.workload);
  const provider = nonEmpty(params.provider);
  const model = nonEmpty(params.model);
  const subjectId = nonEmpty(params.subjectId);
  const q = nonEmpty(params.q);

  return {
    source,
    query: {
      source,
      range,
      status,
      limit: 50,
      ...(service === undefined ? {} : { service }),
      ...(workload === undefined ? {} : { workload }),
      ...(provider === undefined ? {} : { provider }),
      ...(model === undefined ? {} : { model }),
      ...(subjectId === undefined ? {} : { subjectId }),
      ...(q === undefined ? {} : { q }),
    },
  };
}
