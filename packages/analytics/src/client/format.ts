import { z } from "zod";
import type { Severity } from "@shepherdjerred/console-ui";

const COMPACT_NUMBER = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 1,
});
const INTEGER_NUMBER = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});
const USD_FORMAT = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});

const ExportScalarSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
]);

export function toExportScalar(
  value: unknown,
): string | number | boolean | null {
  const parsed = ExportScalarSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  return value === undefined ? null : JSON.stringify(value);
}

export function formatInteger(value: number): string {
  return INTEGER_NUMBER.format(Math.round(value));
}

export function formatCompact(value: number): string {
  if (Math.abs(value) >= 1_000_000) {
    return `${COMPACT_NUMBER.format(value / 1_000_000)}M`;
  }
  if (Math.abs(value) >= 10_000) {
    return `${COMPACT_NUMBER.format(value / 1000)}k`;
  }
  return Number.isInteger(value)
    ? INTEGER_NUMBER.format(value)
    : COMPACT_NUMBER.format(value);
}

export function formatUsd(value: number): string {
  return USD_FORMAT.format(value);
}

export function formatRatePercent(ratio: number): string {
  const pct = ratio <= 1 && ratio >= 0 ? ratio * 100 : ratio;
  return `${COMPACT_NUMBER.format(pct)}%`;
}

export function formatPercent(percent: number): string {
  return `${COMPACT_NUMBER.format(percent)}%`;
}

export function formatMs(ms: number | null): string {
  if (ms === null || !Number.isFinite(ms)) return "—";
  if (ms >= 1000) {
    return `${COMPACT_NUMBER.format(ms / 1000)}s`;
  }
  return `${String(Math.round(ms))}ms`;
}

export function formatOffsetMs(offsetMs: number): string {
  const clamped = Math.max(0, offsetMs);
  if (clamped < 60_000) {
    return `+${(clamped / 1000).toFixed(1)}s`;
  }
  const minutes = Math.floor(clamped / 60_000);
  const seconds = Math.round((clamped % 60_000) / 1000);
  return `+${String(minutes)}m ${String(seconds)}s`;
}

export function formatSecondsBrief(seconds: number | null): string {
  if (seconds === null || !Number.isFinite(seconds)) return "—";
  if (seconds < 60) return `${String(Math.round(seconds))}s`;
  if (seconds < 3600) {
    return `${String(Math.round(seconds / 60))}m`;
  }
  if (seconds < 86_400) {
    return `${COMPACT_NUMBER.format(seconds / 3600)}h`;
  }
  return `${COMPACT_NUMBER.format(seconds / 86_400)}d`;
}

export type VitalRating = {
  readonly label: "Good" | "Needs improvement" | "Poor" | "No data";
  readonly severity: Severity;
};

export function rateLcp(ms: number | null): VitalRating {
  if (ms === null || !Number.isFinite(ms)) {
    return { label: "No data", severity: "unknown" };
  }
  if (ms <= 2500) return { label: "Good", severity: "ok" };
  if (ms <= 4000) return { label: "Needs improvement", severity: "warning" };
  return { label: "Poor", severity: "error" };
}

export function rateInp(ms: number | null): VitalRating {
  if (ms === null || !Number.isFinite(ms)) {
    return { label: "No data", severity: "unknown" };
  }
  if (ms <= 200) return { label: "Good", severity: "ok" };
  if (ms <= 500) return { label: "Needs improvement", severity: "warning" };
  return { label: "Poor", severity: "error" };
}

export function rateCls(cls: number | null): VitalRating {
  if (cls === null || !Number.isFinite(cls)) {
    return { label: "No data", severity: "unknown" };
  }
  if (cls <= 0.1) return { label: "Good", severity: "ok" };
  if (cls <= 0.25) return { label: "Needs improvement", severity: "warning" };
  return { label: "Poor", severity: "error" };
}

/** Parse a bucket label like `2026-04-01` or ISO string into epoch seconds for uPlot. */
export function parseBucketEpochSeconds(bucket: string, index: number): number {
  const isoCandidate = /^\d{4}-\d{2}-\d{2}$/u.test(bucket)
    ? `${bucket}T00:00:00Z`
    : bucket;
  const parsed = Date.parse(isoCandidate);
  return Number.isFinite(parsed) ? Math.floor(parsed / 1000) : index;
}

export type ParsedSelector = {
  readonly tag: string | null;
  readonly role: string | null;
  readonly trackId: string | null;
  readonly raw: string;
};

/** Extract tag, role, and data-track/track_id tokens from a friction selector string. */
export function parseSelectorMeta(selector: string): ParsedSelector {
  const trimmed = selector.trim();
  const tagMatch = /^([a-z][a-z0-9-]*)/iu.exec(trimmed);
  const roleMatch = /\[role=["']?([^"'\]]+)["']?\]/iu.exec(trimmed);
  const trackMatch =
    /\[data-track(?:_id|-id)?=["']?([^"'\]]+)["']?\]/iu.exec(trimmed) ??
    /track_id=([^\s\],]+)/iu.exec(trimmed);
  return {
    tag: tagMatch?.[1]?.toLowerCase() ?? null,
    role: roleMatch?.[1] ?? null,
    trackId: trackMatch?.[1] ?? null,
    raw: trimmed,
  };
}

export function formatColumnHeading(key: string): string {
  return key
    .replaceAll("_", " ")
    .replaceAll(/([a-z0-9])([A-Z])/gu, "$1 $2")
    .replace(/^./u, (ch) => ch.toUpperCase());
}

export function formatTableScalar(columnKey: string, value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") {
    const lower = columnKey.toLowerCase();
    if (
      lower.includes("usd") ||
      lower.includes("spend") ||
      lower.includes("cpa") ||
      lower.includes("cpi") ||
      lower.includes("cpc")
    ) {
      return formatUsd(value);
    }
    if (
      lower.includes("ctr") ||
      lower.includes("rate") ||
      lower.includes("pct")
    ) {
      return formatRatePercent(value);
    }
    if (lower.endsWith("ms") || lower.includes("_ms")) {
      return formatMs(value);
    }
    return formatCompact(value);
  }
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** Trigger a browser file download for CSV or JSON data. */
export function downloadTextFile(
  filename: string,
  content: string,
  mimeType: string,
): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}
