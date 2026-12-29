import {
  StageFilterSchema,
  type StageFilter,
} from "@shepherdjerred/analytics/contract";
import { z } from "zod";
import {
  DashboardIdSchema,
  type DashboardId,
} from "@shepherdjerred/analytics/shared/dashboards.ts";

export const COMMON_OPTIONS = {
  json: { type: "boolean", default: false },
  url: { type: "string" },
} as const;

export const SqlFormatSchema = z.enum(["markdown", "json", "csv"]);
export type SqlFormat = z.infer<typeof SqlFormatSchema>;

export const RetentionIntervalSchema = z.enum(["day", "week"]);
export type RetentionInterval = z.infer<typeof RetentionIntervalSchema>;

export const FunnelEntitySchema = z.enum(["person", "distinct_id", "guild"]);
export type FunnelEntity = z.infer<typeof FunnelEntitySchema>;

const WINDOW_UNITS: Readonly<Record<string, number>> = {
  m: 1,
  h: 60,
  d: 60 * 24,
};

const MAX_WINDOW_MINUTES = 60 * 24 * 30;
const MIN_FUNNEL_STEPS = 2;
const MAX_FUNNEL_STEPS = 8;

export function parseIntRange(
  raw: string | undefined,
  flagName: string,
  bounds: { readonly min: number; readonly max: number },
): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/u.test(raw)) {
    throw new Error(`Invalid ${flagName}: ${raw}. Expected an integer.`);
  }
  const value = Number.parseInt(raw, 10);
  if (
    !Number.isSafeInteger(value) ||
    value < bounds.min ||
    value > bounds.max
  ) {
    throw new Error(
      `Invalid ${flagName}: ${raw}. Expected an integer between ${String(bounds.min)} and ${String(bounds.max)}.`,
    );
  }
  return value;
}

export function parseStageFlag(raw: string | undefined): StageFilter {
  if (raw === undefined) return "prod";
  const parsed = StageFilterSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `Invalid --stage: ${raw}. Expected one of: prod, beta, dev, all.`,
    );
  }
  return parsed.data;
}

export function parseWindowMinutes(
  raw: string | undefined,
): number | undefined {
  if (raw === undefined) return undefined;
  const match = /^(\d+)([mhd])$/iu.exec(raw.trim());
  if (match === null) {
    throw new Error(
      `Invalid --window: ${raw}. Expected a duration like 30m, 24h, or 7d.`,
    );
  }
  const amount = Number.parseInt(match[1] ?? "", 10);
  const unit = (match[2] ?? "").toLowerCase();
  const multiplier = WINDOW_UNITS[unit];
  if (multiplier === undefined || !Number.isSafeInteger(amount) || amount < 1) {
    throw new Error(`Invalid --window: ${raw}.`);
  }
  const minutes = amount * multiplier;
  if (minutes > MAX_WINDOW_MINUTES) {
    throw new Error(
      `Invalid --window: ${raw}. Maximum conversion window is 30d.`,
    );
  }
  return minutes;
}

export function parseFunnelSteps(raw: string | undefined): readonly string[] {
  if (raw === undefined || raw.trim().length === 0) {
    throw new Error(
      "--steps is required. Usage: toolkit analytics funnel --steps <e1,e2,...>",
    );
  }
  const steps = raw
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  if (steps.length < MIN_FUNNEL_STEPS || steps.length > MAX_FUNNEL_STEPS) {
    throw new Error(
      `Invalid --steps: expected between ${String(MIN_FUNNEL_STEPS)} and ${String(MAX_FUNNEL_STEPS)} comma-separated events, got ${String(steps.length)}.`,
    );
  }
  return steps;
}

export function parseDashboardId(raw: string | undefined): DashboardId {
  if (raw === undefined || raw.length === 0) {
    throw new Error(
      `Dashboard ID is required. Valid IDs: ${DashboardIdSchema.options.join(", ")}`,
    );
  }
  const parsed = DashboardIdSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `Unknown dashboard ID: ${raw}. Valid IDs: ${DashboardIdSchema.options.join(", ")}`,
    );
  }
  return parsed.data;
}

export function parseRetentionInterval(
  raw: string | undefined,
): RetentionInterval {
  if (raw === undefined) return "week";
  const parsed = RetentionIntervalSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid --interval: ${raw}. Expected day or week.`);
  }
  return parsed.data;
}

export function parseFunnelEntity(raw: string | undefined): FunnelEntity {
  if (raw === undefined) return "person";
  const parsed = FunnelEntitySchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `Invalid --entity: ${raw}. Expected person, distinct_id, or guild.`,
    );
  }
  return parsed.data;
}

export function parseSqlFormat(
  raw: string | undefined,
  jsonFlag: boolean,
): SqlFormat {
  if (raw === undefined) {
    return jsonFlag ? "json" : "markdown";
  }
  const parsed = SqlFormatSchema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(
      `Invalid --format: ${raw}. Expected markdown, json, or csv.`,
    );
  }
  return parsed.data;
}

export function rejectUnexpectedPositionals(
  positionals: readonly string[],
  usage: string,
): void {
  if (positionals.length > 0) {
    throw new Error(
      `Unexpected positional argument: ${positionals.join(" ")}. Usage: ${usage}`,
    );
  }
}

export function requireSinglePositional(
  positionals: readonly string[],
  label: string,
  usage: string,
): string {
  const first = positionals[0];
  if (first === undefined || first.length === 0 || positionals.length > 1) {
    throw new Error(`${label} is required. Usage: ${usage}`);
  }
  return first;
}
