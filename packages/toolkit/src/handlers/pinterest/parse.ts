import type { z } from "zod";
import {
  PinterestAnalyticsLevelSchema,
  PinterestEntityStatusSchema,
  PinterestGranularitySchema,
  PinterestTargetingTypeSchema,
  type PinterestAnalyticsLevel,
  type PinterestGranularity,
  type PinterestTargetingType,
} from "@shepherdjerred/ops-clients/pinterest/schemas.ts";

export function isHelpRequested(
  subcommand: string | undefined,
  args: readonly string[],
): boolean {
  return (
    subcommand === "--help" ||
    subcommand === "-h" ||
    subcommand === "help" ||
    args.includes("--help") ||
    args.includes("-h")
  );
}

export function splitCsv(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined;
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  return parts.length === 0 ? undefined : parts;
}

export function parseDollarFlag(
  raw: string | undefined,
  flagName: string,
): number | undefined {
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(
      `Invalid ${flagName}: "${raw}". Expected a non-negative dollar amount (e.g. 5 or 10).`,
    );
  }
  return value;
}

export function parseEnumValue<T>(
  raw: string | undefined,
  schema: z.ZodType<T>,
  flagName: string,
): T | undefined {
  if (raw === undefined) return undefined;
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    throw new Error(`Invalid ${flagName}: "${raw}".`);
  }
  return parsed.data;
}

export function parseStatuses(raw: string | undefined): string[] | undefined {
  const parts = splitCsv(raw);
  if (parts === undefined) return undefined;
  return parts.map((part) => {
    const upper = part.toUpperCase();
    const parsed = PinterestEntityStatusSchema.safeParse(upper);
    if (!parsed.success) {
      throw new Error(
        `Invalid status "${part}". Allowed: ${PinterestEntityStatusSchema.options.join(", ")}.`,
      );
    }
    return parsed.data;
  });
}

export function parseAnalyticsLevel(
  raw: string | undefined,
): PinterestAnalyticsLevel {
  const normalized = (raw ?? "account").replace("-", "_");
  const parsed = PinterestAnalyticsLevelSchema.safeParse(normalized);
  if (!parsed.success) {
    throw new Error(
      `Invalid --level "${raw ?? ""}". Allowed: account, campaign, ad-group, ad.`,
    );
  }
  return parsed.data;
}

export function parseGranularity(
  raw: string | undefined,
): PinterestGranularity | undefined {
  if (raw === undefined) return undefined;
  return parseEnumValue(
    raw.toUpperCase(),
    PinterestGranularitySchema,
    "--granularity",
  );
}

export function parseTargetingTypes(
  raw: string | undefined,
): PinterestTargetingType[] {
  const parts = splitCsv(raw);
  if (parts === undefined || parts.length === 0) {
    throw new Error(
      `--by is required. Allowed: ${PinterestTargetingTypeSchema.options.join(", ")}.`,
    );
  }
  return parts.map((part) => {
    const parsed = PinterestTargetingTypeSchema.safeParse(part.toUpperCase());
    if (!parsed.success) {
      throw new Error(
        `Invalid targeting type "${part}". Allowed: ${PinterestTargetingTypeSchema.options.join(", ")}.`,
      );
    }
    return parsed.data;
  });
}

export function parsePortFlag(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/u.test(raw)) {
    throw new Error(
      `Invalid --port "${raw}". Expected an integer 1024..65535.`,
    );
  }
  const port = Number.parseInt(raw, 10);
  if (port < 1024 || port > 65_535) {
    throw new Error(`Invalid --port "${raw}". Expected 1024..65535.`);
  }
  return port;
}
