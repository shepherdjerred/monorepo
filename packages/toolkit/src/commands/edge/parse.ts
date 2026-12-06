import { parseArgs } from "node:util";
import { z } from "zod";
import { parseSinceDurationMs } from "#commands/edge/index.ts";
import { BotCategoryFilterSchema } from "@shepherdjerred/ops-clients/web-insights/edge-bots.ts";
import type { BotCategoryFilter } from "@shepherdjerred/ops-clients/web-insights/edge-bots.ts";
import { buildStatusFilterClause } from "@shepherdjerred/ops-clients/web-insights/edge-queries.ts";

const DnsRcodeSchema = z.enum([
  "NOERROR",
  "NXDOMAIN",
  "SERVFAIL",
  "REFUSED",
  "FORMERR",
  "NOTIMP",
]);

export type ParsedEdgeInvocation =
  | { readonly kind: "zones"; readonly json: boolean }
  | {
      readonly kind: "summary";
      readonly zone: string;
      readonly since: string;
      readonly json: boolean;
    }
  | {
      readonly kind: "hosts";
      readonly zone: string;
      readonly since: string;
      readonly limit: number;
      readonly json: boolean;
    }
  | {
      readonly kind: "paths";
      readonly zone: string;
      readonly host?: string | undefined;
      readonly since: string;
      readonly status?: string | undefined;
      readonly limit: number;
      readonly json: boolean;
    }
  | {
      readonly kind: "statuses";
      readonly zone: string;
      readonly host?: string | undefined;
      readonly since: string;
      readonly json: boolean;
    }
  | {
      readonly kind: "bots";
      readonly zone: string;
      readonly host?: string | undefined;
      readonly since: string;
      readonly category: BotCategoryFilter;
      readonly includePaths: boolean;
      readonly includeSettings: boolean;
      readonly limit: number;
      readonly json: boolean;
    }
  | {
      readonly kind: "rum";
      readonly site?: string | undefined;
      readonly since: string;
      readonly json: boolean;
    }
  | {
      readonly kind: "dns";
      readonly zone: string;
      readonly since: string;
      readonly rcode?: string | undefined;
      readonly limit: number;
      readonly json: boolean;
    }
  | {
      readonly kind: "r2";
      readonly bucket?: string | undefined;
      readonly since: string;
      readonly json: boolean;
    }
  | {
      readonly kind: "speed";
      readonly zone: string;
      readonly json: boolean;
    };

function rejectPositionals(
  positionals: readonly string[],
  subcommand: string,
): void {
  if (positionals.length > 0) {
    throw new Error(
      `Unexpected positional argument(s) for "toolkit edge ${subcommand}": ${positionals.join(" ")}`,
    );
  }
}

function requireZoneFlag(zone: string | undefined, subcommand: string): string {
  if (zone === undefined || zone.trim().length === 0) {
    throw new Error(
      `Missing required flag --zone <domain-or-id> for "toolkit edge ${subcommand}".`,
    );
  }
  return zone.trim();
}

function parsePositiveInt(
  raw: string | undefined,
  flagName: string,
  defaultValue: number,
): number {
  if (raw === undefined) {
    return defaultValue;
  }
  if (!/^\d+$/u.test(raw)) {
    throw new Error(
      `Invalid ${flagName}: "${raw}". Expected a positive integer.`,
    );
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(
      `Invalid ${flagName}: "${raw}". Expected a positive integer.`,
    );
  }
  return parsed;
}

function validateSince(raw: string | undefined, defaultValue: string): string {
  const value = raw ?? defaultValue;
  parseSinceDurationMs(value);
  return value;
}

function parseCategoryFlag(raw: string | undefined): BotCategoryFilter {
  if (raw === undefined) {
    return "all";
  }
  const parsed = BotCategoryFilterSchema.safeParse(raw.trim().toLowerCase());
  if (!parsed.success) {
    throw new Error(
      `Invalid --category: "${raw}". Expected one of: ai-search, ai-training, search, all.`,
    );
  }
  return parsed.data;
}

function parseRcodeFlag(raw: string | undefined): string | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const parsed = DnsRcodeSchema.safeParse(raw.trim().toUpperCase());
  if (!parsed.success) {
    throw new Error(
      `Invalid --rcode: "${raw}". Expected one of: NOERROR, NXDOMAIN, SERVFAIL, REFUSED, FORMERR, NOTIMP.`,
    );
  }
  return parsed.data;
}

function parseZoneAnalyticsInvocation(
  subcommand: string,
  args: string[],
): ParsedEdgeInvocation | null {
  switch (subcommand) {
    case "summary": {
      const { values, positionals } = parseArgs({
        args,
        options: {
          zone: { type: "string" },
          since: { type: "string" },
          json: { type: "boolean", default: false },
        },
        allowPositionals: true,
        strict: true,
      });
      rejectPositionals(positionals, subcommand);
      return {
        kind: "summary",
        zone: requireZoneFlag(values.zone, subcommand),
        since: validateSince(values.since, "7d"),
        json: values.json,
      };
    }
    case "hosts": {
      const { values, positionals } = parseArgs({
        args,
        options: {
          zone: { type: "string" },
          since: { type: "string" },
          limit: { type: "string" },
          json: { type: "boolean", default: false },
        },
        allowPositionals: true,
        strict: true,
      });
      rejectPositionals(positionals, subcommand);
      return {
        kind: "hosts",
        zone: requireZoneFlag(values.zone, subcommand),
        since: validateSince(values.since, "24h"),
        limit: parsePositiveInt(values.limit, "--limit", 25),
        json: values.json,
      };
    }
    case "paths": {
      const { values, positionals } = parseArgs({
        args,
        options: {
          zone: { type: "string" },
          host: { type: "string" },
          since: { type: "string" },
          status: { type: "string" },
          limit: { type: "string" },
          json: { type: "boolean", default: false },
        },
        allowPositionals: true,
        strict: true,
      });
      rejectPositionals(positionals, subcommand);
      if (values.status !== undefined) {
        buildStatusFilterClause(values.status);
      }
      return {
        kind: "paths",
        zone: requireZoneFlag(values.zone, subcommand),
        host: values.host,
        since: validateSince(values.since, "24h"),
        status: values.status,
        limit: parsePositiveInt(values.limit, "--limit", 25),
        json: values.json,
      };
    }
    case "statuses": {
      const { values, positionals } = parseArgs({
        args,
        options: {
          zone: { type: "string" },
          host: { type: "string" },
          since: { type: "string" },
          json: { type: "boolean", default: false },
        },
        allowPositionals: true,
        strict: true,
      });
      rejectPositionals(positionals, subcommand);
      return {
        kind: "statuses",
        zone: requireZoneFlag(values.zone, subcommand),
        host: values.host,
        since: validateSince(values.since, "24h"),
        json: values.json,
      };
    }
    case "bots": {
      const { values, positionals } = parseArgs({
        args,
        options: {
          zone: { type: "string" },
          host: { type: "string" },
          since: { type: "string" },
          category: { type: "string" },
          paths: { type: "boolean", default: false },
          settings: { type: "boolean", default: false },
          limit: { type: "string" },
          json: { type: "boolean", default: false },
        },
        allowPositionals: true,
        strict: true,
      });
      rejectPositionals(positionals, subcommand);
      return {
        kind: "bots",
        zone: requireZoneFlag(values.zone, subcommand),
        host: values.host,
        since: validateSince(values.since, "24h"),
        category: parseCategoryFlag(values.category),
        includePaths: values.paths,
        includeSettings: values.settings,
        limit: parsePositiveInt(values.limit, "--limit", 50),
        json: values.json,
      };
    }
    default:
      return null;
  }
}

export function parseEdgeInvocation(
  subcommand: string,
  args: string[],
): ParsedEdgeInvocation {
  const zoneInvocation = parseZoneAnalyticsInvocation(subcommand, args);
  if (zoneInvocation !== null) {
    return zoneInvocation;
  }
  switch (subcommand) {
    case "zones": {
      const { values, positionals } = parseArgs({
        args,
        options: { json: { type: "boolean", default: false } },
        allowPositionals: true,
        strict: true,
      });
      rejectPositionals(positionals, subcommand);
      return { kind: "zones", json: values.json };
    }
    case "rum": {
      const { values, positionals } = parseArgs({
        args,
        options: {
          site: { type: "string" },
          since: { type: "string" },
          json: { type: "boolean", default: false },
        },
        allowPositionals: true,
        strict: true,
      });
      rejectPositionals(positionals, subcommand);
      return {
        kind: "rum",
        site: values.site,
        since: validateSince(values.since, "24h"),
        json: values.json,
      };
    }
    case "dns": {
      const { values, positionals } = parseArgs({
        args,
        options: {
          zone: { type: "string" },
          since: { type: "string" },
          rcode: { type: "string" },
          limit: { type: "string" },
          json: { type: "boolean", default: false },
        },
        allowPositionals: true,
        strict: true,
      });
      rejectPositionals(positionals, subcommand);
      return {
        kind: "dns",
        zone: requireZoneFlag(values.zone, subcommand),
        since: validateSince(values.since, "24h"),
        rcode: parseRcodeFlag(values.rcode),
        limit: parsePositiveInt(values.limit, "--limit", 25),
        json: values.json,
      };
    }
    case "r2": {
      const { values, positionals } = parseArgs({
        args,
        options: {
          bucket: { type: "string" },
          since: { type: "string" },
          json: { type: "boolean", default: false },
        },
        allowPositionals: true,
        strict: true,
      });
      rejectPositionals(positionals, subcommand);
      return {
        kind: "r2",
        bucket: values.bucket,
        since: validateSince(values.since, "24h"),
        json: values.json,
      };
    }
    case "speed": {
      const { values, positionals } = parseArgs({
        args,
        options: {
          zone: { type: "string" },
          json: { type: "boolean", default: false },
        },
        allowPositionals: true,
        strict: true,
      });
      rejectPositionals(positionals, subcommand);
      return {
        kind: "speed",
        zone: requireZoneFlag(values.zone, subcommand),
        json: values.json,
      };
    }
    default:
      throw new Error(`Unknown edge subcommand: ${subcommand}`);
  }
}
