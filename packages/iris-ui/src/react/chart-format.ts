import { z } from "zod";

export const CHART_VARIANTS = [
  "line",
  "area",
  "stacked-area",
  "bar",
  "grouped-bar",
  "stacked-bar",
  "horizontal-bar",
  "scatter",
  "donut",
  "pie",
] as const;

export type ChartVariant = (typeof CHART_VARIANTS)[number];

export const CHART_UNITS = [
  "number",
  "currency",
  "percent",
  "bytes",
  "ms",
] as const;

export type ChartUnit = (typeof CHART_UNITS)[number];

export const ChartSeriesSchema = z.object({
  name: z.string().min(1),
  values: z.array(z.number().nullable()),
  color: z.string().optional(),
});

export const ChartThresholdSchema = z.object({
  value: z.number(),
  label: z.string().min(1),
  color: z.string().optional(),
});

export const ChartSpecSchema = z.object({
  title: z.string().optional(),
  variant: z.enum(CHART_VARIANTS).default("line"),
  height: z.number().min(140).max(480).optional(),
  unit: z.enum(CHART_UNITS).default("number"),
  currencyCode: z.string().length(3).optional(),
  suffix: z.string().max(16).optional(),
  decimals: z.number().int().min(0).max(4).optional(),
  labels: z.array(z.string()).default([]),
  series: z.array(ChartSeriesSchema).min(1),
  thresholds: z.array(ChartThresholdSchema).optional(),
});

export type ChartThresholdSpec = z.infer<typeof ChartThresholdSchema>;
export type ChartSpec = z.infer<typeof ChartSpecSchema>;

export type ChartFormatOptions = {
  readonly unit?: ChartUnit | undefined;
  readonly currencyCode?: string | undefined;
  readonly suffix?: string | undefined;
  readonly decimals?: number | undefined;
  readonly compact?: boolean | undefined;
};

export const DEFAULT_SERIES_TOKENS = [
  "accent",
  "blue",
  "emerald",
  "amber",
  "violet",
  "cyan",
  "rose",
  "slate",
] as const;

export const DEFAULT_FALLBACK_HEX = [
  "#a64b2a",
  "#3a5f8a",
  "#3a6b52",
  "#9c6a24",
  "#6d5285",
  "#2e6b73",
  "#a3424f",
  "#656058",
] as const;

function formatBytesValue(value: number): string {
  const abs = Math.abs(value);
  const units = ["B", "KB", "MB", "GB", "TB"];
  let idx = 0;
  let scaled = abs;
  while (scaled >= 1024 && idx < units.length - 1) {
    scaled /= 1024;
    idx += 1;
  }
  const sign = value < 0 ? "-" : "";
  const formatted =
    idx === 0 || scaled >= 10 ? scaled.toFixed(0) : scaled.toFixed(1);
  return `${sign}${formatted} ${units[idx] ?? "B"}`;
}

function formatMsValue(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 60_000) return `${(value / 60_000).toFixed(1)}m`;
  if (abs >= 1000) return `${(value / 1000).toFixed(abs >= 10_000 ? 1 : 2)}s`;
  return `${String(Math.round(value))}ms`;
}

function formatCurrencyValue(
  value: number,
  options: ChartFormatOptions,
  compact: boolean,
  maxFractionDigits: number,
): string {
  const currency = (options.currencyCode ?? "USD").toUpperCase();
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency,
      notation: compact ? "compact" : "standard",
      maximumFractionDigits: compact ? 1 : maxFractionDigits,
    }).format(value);
  } catch {
    return `$${value.toFixed(maxFractionDigits)}`;
  }
}

function resolveDefaultDecimals(value: number): number {
  if (Number.isInteger(value)) return 0;
  return Math.abs(value) >= 100 ? 1 : 2;
}

function formatPercentValue(
  value: number,
  options: ChartFormatOptions,
): string {
  const maxFractionDigits =
    options.decimals ?? (Number.isInteger(value) ? 0 : 1);
  return `${new Intl.NumberFormat(undefined, {
    maximumFractionDigits: maxFractionDigits,
  }).format(value)}%`;
}

function formatPlainNumberValue(
  value: number,
  compact: boolean,
  maxFractionDigits: number,
): string {
  return new Intl.NumberFormat(undefined, {
    notation: compact ? "compact" : "standard",
    maximumFractionDigits: compact ? 1 : maxFractionDigits,
  }).format(value);
}

function formatValueByUnit(input: {
  readonly unit: ChartUnit;
  readonly value: number;
  readonly options: ChartFormatOptions;
  readonly compact: boolean;
  readonly maxFractionDigits: number;
}): string {
  const { unit, value, options, compact, maxFractionDigits } = input;
  switch (unit) {
    case "currency":
      return formatCurrencyValue(value, options, compact, maxFractionDigits);
    case "percent":
      return formatPercentValue(value, options);
    case "bytes":
      return formatBytesValue(value);
    case "ms":
      return formatMsValue(value);
    case "number":
      return formatPlainNumberValue(value, compact, maxFractionDigits);
  }
}

export function formatChartValue(
  value: number | null | undefined,
  options: ChartFormatOptions = {},
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return "—";
  }
  const unit = options.unit ?? "number";
  const compact = options.compact === true && Math.abs(value) >= 10_000;
  const maxFractionDigits = options.decimals ?? resolveDefaultDecimals(value);
  const base = formatValueByUnit({
    unit,
    value,
    options,
    compact,
    maxFractionDigits,
  });
  const suffix = options.suffix ?? "";
  return suffix === "" ? base : `${base}${suffix}`;
}

function escapeCsvCell(value: string): string {
  if (/[",\n\r]/u.test(value)) {
    return `"${value.replaceAll('"', '""')}"`;
  }
  return value;
}

export function serializeChartCsv(
  labels: readonly string[],
  series: readonly {
    readonly name: string;
    readonly values: readonly (number | null)[];
  }[],
): string {
  const count = Math.max(
    labels.length,
    ...series.map((entry) => entry.values.length),
  );
  const header = ["Label", ...series.map((entry) => entry.name)]
    .map((cell) => escapeCsvCell(cell))
    .join(",");
  const rows: string[] = [header];
  for (let i = 0; i < count; i += 1) {
    const cells = [
      labels[i] ?? String(i + 1),
      ...series.map((entry) => {
        const v = entry.values[i];
        return v === null || v === undefined ? "" : String(v);
      }),
    ];
    rows.push(cells.map((cell) => escapeCsvCell(cell)).join(","));
  }
  return rows.join("\r\n");
}

function triggerDownload(url: string, filename: string, revoke: boolean): void {
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.append(a);
  a.click();
  a.remove();
  if (revoke) {
    setTimeout(() => {
      URL.revokeObjectURL(url);
    }, 0);
  }
}

export function downloadChartImage(
  container: HTMLElement | null,
  title: string,
): void {
  if (container === null) return;
  const slug =
    title
      .toLowerCase()
      .replaceAll(/[^a-z0-9]+/gu, "-")
      .replaceAll(/^-|-$/gu, "") || "chart";
  const canvas = container.querySelector("canvas");
  if (canvas instanceof HTMLCanvasElement) {
    triggerDownload(canvas.toDataURL("image/png"), `${slug}.png`, false);
    return;
  }
  const svg = container.querySelector("svg");
  if (svg instanceof SVGSVGElement) {
    const serialized = new XMLSerializer().serializeToString(svg);
    const blob = new Blob([serialized], {
      type: "image/svg+xml;charset=utf-8",
    });
    triggerDownload(URL.createObjectURL(blob), `${slug}.svg`, true);
  }
}
