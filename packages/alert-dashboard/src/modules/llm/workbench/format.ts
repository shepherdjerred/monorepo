import { formatRecordedUsd } from "#modules/llm/trace-cost.ts";

const compact = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

export const UNKNOWN = "Unknown";

export function formatTokens(value: number): string {
  return compact
    .format(value)
    .toLowerCase()
    .replace("m", "M")
    .replace("b", "B");
}

/** Each unit is chosen after rounding, so nothing reads as "1m 60s". */
export function formatMs(value: number | null): string {
  if (value === null) return "—";
  const ms = Math.round(value);
  if (ms < 1000) return `${String(ms)}ms`;
  if (ms < 59_995) return `${(ms / 1000).toFixed(2)}s`;
  const seconds = Math.round(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? `${String(minutes)}m ${String(seconds % 60)}s`
    : `${String(Math.floor(minutes / 60))}h ${String(minutes % 60)}m`;
}

export function formatRatio(value: number | null): string {
  return value === null ? "—" : `${(value * 100).toFixed(1)}%`;
}

/**
 * Money for a group of requests. Unpriced requests add nothing to the sum, so
 * a sum that lacks some of them is a floor, and one that lacks all is unknown.
 */
export function formatGroupCost(
  usd: number,
  group: {
    readonly request_count: number;
    readonly unpriced_request_count: number;
  },
): string {
  const { request_count: requests, unpriced_request_count: unpriced } = group;
  if (unpriced > 0 && unpriced >= requests) return "Unpriced";
  return unpriced > 0 && usd > 0
    ? `≥ ${formatRecordedUsd(usd)}`
    : formatRecordedUsd(usd);
}
