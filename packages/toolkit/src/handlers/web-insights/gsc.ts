import { parseArgs } from "node:util";
import {
  isWebInsightsHelpRequested as isHelpRequested,
  parseJsonOnlyFlags,
  requireSiteFlag,
} from "#handlers/web-insights/args.ts";
import type { z } from "zod";
import {
  gscInspectCommand,
  gscQueryCommand,
  gscSitemapsCommand,
  gscSitesCommand,
} from "#commands/gsc/index.ts";
import { redactGscSecrets } from "@shepherdjerred/ops-clients/web-insights/gsc-auth.ts";
import {
  parseDimensionFilter,
  resolveDateRange,
} from "@shepherdjerred/ops-clients/web-insights/gsc-client.ts";
import {
  GscDataStateSchema,
  GscDimensionSchema,
  GscSearchTypeSchema,
  type GscDimension,
} from "@shepherdjerred/ops-clients/web-insights/gsc-schemas.ts";

const HELP_TEXT = `
toolkit gsc - Google Search Console (read-only)

Subcommands:
  sites                                List verified Search Console properties
  query                                Query Search Analytics performance data
  inspect --site <site> <url>          Inspect URL index status
  sitemaps --site <site> [feedpath]    List sitemaps or fetch a single sitemap

Query options:
  --site <site>                        Required. Domain or URL-prefix property (e.g. sjer.red, sc-domain:sjer.red)
  --since <7d|28d|90d|12m>             Relative date window (default: 28d; accounts for 2-day final data lag)
  --start <YYYY-MM-DD>                 Explicit start date (cannot combine with --since)
  --end <YYYY-MM-DD>                   Explicit end date (defaults to latest available date)
  --dimensions <list>                  Comma-separated: query,page,country,device,date,searchAppearance
  --filter <expr>                      Repeatable filter: <dim><op><val> (==, !=, ~, !~, =*, !*)
  --type <type>                        web | image | video | news | discover | googleNews (default: web)
  --state <final|all>                  Data freshness state (default: final)
  --limit <1..25000>                   Maximum rows to return (default: 50)
  --start-row <n>                      Zero-based row offset for pagination

Inspect options:
  --site <site>                        Required. Property URL or domain
  --lang <bcp47>                       Optional BCP-47 language code (e.g. en-US)

Common options:
  --json                               Output structured JSON
  -h, --help                           Show this help message

Environment:
  GSC_SERVICE_ACCOUNT_JSON             Google service account JSON (resolved lazily via toolkit credentials)
`;

function parseEnumFlag<T>(
  raw: string | undefined,
  schema: z.ZodType<T>,
  flagName: string,
): T | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    throw new Error(`Invalid ${flagName}: "${raw}".`);
  }
  return result.data;
}

function parseIntFlag(
  raw: string | undefined,
  flagName: string,
  min: number,
  max: number,
): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!/^\d+$/u.test(raw)) {
    throw new Error(
      `Invalid ${flagName}: "${raw}". Expected an integer between ${String(min)} and ${String(max)}.`,
    );
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(
      `Invalid ${flagName}: "${raw}". Expected an integer between ${String(min)} and ${String(max)}.`,
    );
  }
  return value;
}

function parseDimensionsFlag(
  raw: string | undefined,
): GscDimension[] | undefined {
  if (raw === undefined) {
    return undefined;
  }
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) {
    throw new Error(
      `Invalid --dimensions: "${raw}". Allowed: ${GscDimensionSchema.options.join(", ")}.`,
    );
  }
  const result: GscDimension[] = [];
  for (const part of parts) {
    const parsed = GscDimensionSchema.safeParse(part);
    if (!parsed.success) {
      throw new Error(
        `Invalid dimension "${part}" in --dimensions. Allowed: ${GscDimensionSchema.options.join(", ")}.`,
      );
    }
    if (!result.includes(parsed.data)) {
      result.push(parsed.data);
    }
  }
  return result;
}

async function runSitesSubcommand(args: string[]): Promise<void> {
  const { json } = parseJsonOnlyFlags(args, "toolkit gsc sites [--json]");
  await gscSitesCommand({ json });
}

async function runQuerySubcommand(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      site: { type: "string" },
      since: { type: "string" },
      start: { type: "string" },
      end: { type: "string" },
      dimensions: { type: "string" },
      filter: { type: "string", multiple: true },
      type: { type: "string" },
      state: { type: "string" },
      limit: { type: "string" },
      "start-row": { type: "string" },
      json: { type: "boolean", default: false },
    },
    allowPositionals: true,
    strict: true,
  });
  if (positionals.length > 0) {
    throw new Error(
      `Unexpected positional argument: ${positionals.join(" ")}. Usage: toolkit gsc query --site <site> [options]`,
    );
  }

  const site = requireSiteFlag(
    values.site,
    "toolkit gsc query --site <site> [--since 28d] [--dimensions query,page] [--json]",
  );
  const state = parseEnumFlag(values.state, GscDataStateSchema, "--state");
  const { startDate, endDate } = resolveDateRange({
    since: values.since,
    start: values.start,
    end: values.end,
    state,
  });
  const dimensions = parseDimensionsFlag(values.dimensions);
  const filters = (values.filter ?? []).map((expr) =>
    parseDimensionFilter(expr),
  );
  const type = parseEnumFlag(values.type, GscSearchTypeSchema, "--type");
  const limit = parseIntFlag(values.limit, "--limit", 1, 25_000) ?? 50;
  const startRow = parseIntFlag(
    values["start-row"],
    "--start-row",
    0,
    1_000_000,
  );

  await gscQueryCommand({
    site,
    startDate,
    endDate,
    dimensions,
    filters,
    type,
    state,
    limit,
    startRow,
    json: values.json,
  });
}

async function runInspectSubcommand(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      site: { type: "string" },
      lang: { type: "string" },
      json: { type: "boolean", default: false },
    },
    allowPositionals: true,
    strict: true,
  });

  const usage =
    "toolkit gsc inspect --site <site> <url> [--lang en-US] [--json]";
  const site = requireSiteFlag(values.site, usage);
  const targetUrl = positionals[0];
  if (
    targetUrl === undefined ||
    targetUrl.trim().length === 0 ||
    positionals.length > 1
  ) {
    throw new Error(`Exactly one URL to inspect is required. Usage: ${usage}`);
  }
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(targetUrl);
  } catch {
    throw new Error(`Invalid URL to inspect: "${targetUrl}".`);
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error(
      `URL to inspect must use http:// or https://: "${targetUrl}".`,
    );
  }

  await gscInspectCommand({
    site,
    url: targetUrl,
    languageCode: values.lang,
    json: values.json,
  });
}

async function runSitemapsSubcommand(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      site: { type: "string" },
      json: { type: "boolean", default: false },
    },
    allowPositionals: true,
    strict: true,
  });

  const usage = "toolkit gsc sitemaps --site <site> [feedpath] [--json]";
  const site = requireSiteFlag(values.site, usage);
  if (positionals.length > 1) {
    throw new Error(
      `At most one sitemap feedpath may be provided. Usage: ${usage}`,
    );
  }

  await gscSitemapsCommand({
    site,
    feedpath: positionals[0],
    json: values.json,
  });
}

export async function dispatchGscSubcommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  if (subcommand === undefined || isHelpRequested(subcommand, args)) {
    console.log(HELP_TEXT.trim());
    return;
  }

  switch (subcommand) {
    case "sites":
      await runSitesSubcommand(args);
      return;
    case "query":
      await runQuerySubcommand(args);
      return;
    case "inspect":
      await runInspectSubcommand(args);
      return;
    case "sitemaps":
      await runSitemapsSubcommand(args);
      return;
    default:
      throw new Error(`Unknown gsc subcommand: ${subcommand}`);
  }
}

export async function handleGscCommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  try {
    await dispatchGscSubcommand(subcommand, args);
  } catch (error) {
    const rawMessage =
      error instanceof Error ? error.message : "Unknown error occurred";
    const envSecret = Bun.env["GSC_SERVICE_ACCOUNT_JSON"];
    const safeMessage = redactGscSecrets(
      rawMessage,
      envSecret === undefined ? [] : [envSecret],
    );
    console.error(`Error: ${safeMessage}`);
    process.exit(1);
  }
}
