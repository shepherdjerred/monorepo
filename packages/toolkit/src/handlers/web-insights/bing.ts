import { parseArgs } from "node:util";
import {
  isWebInsightsHelpRequested as isHelpRequested,
  parseJsonOnlyFlags,
  requireSiteFlag,
} from "#handlers/web-insights/args.ts";
import {
  bingCrawlCommand,
  bingIndexNowCommand,
  bingIssuesCommand,
  bingPagesCommand,
  bingQueriesCommand,
  bingSitemapsCommand,
  bingSitesCommand,
  bingTrafficCommand,
  bingUrlInfoCommand,
} from "#commands/bing/index.ts";
import { sanitizeBingText } from "@shepherdjerred/ops-clients/web-insights/bing-client.ts";

const HELP_TEXT = `
toolkit bing - Bing Webmaster Tools & IndexNow

Subcommands:
  sites                                List verified Bing Webmaster sites
  queries --site <site>                Query search keyword statistics
  pages --site <site>                  Query page performance statistics
  traffic --site <site>                Query rank and traffic summary
  crawl --site <site>                  Query crawl statistics
  issues --site <site>                 Query crawl issues
  sitemaps --site <site>               List submitted sitemaps/feeds
  url-info --site <site> <url>         Inspect crawl/index info for a URL
  indexnow --host <host> [urls...]     Submit URLs to IndexNow

Common options:
  --site <site>                        Domain or site URL (e.g. sjer.red, https://sjer.red/)
  --limit <n>                          Limit rows returned (for queries, pages, traffic, crawl, issues)
  --json                               Output structured JSON
  -h, --help                           Show this help message

IndexNow options:
  --host <host>                        Required. Bare hostname (e.g. sjer.red)
  --key <key>                          IndexNow key (resolves INDEXNOW_KEY lazily when omitted)
  --key-location <url>                 Override key file URL (default: https://<host>/<key>.txt)
  --sitemap <url>                      Extract URLs from a sitemap or sitemap index XML
  --no-verify                          Skip verifying the key file before submitting
  --dry-run                            Validate and preview without submitting to IndexNow

Environment:
  BING_WEBMASTER_API_KEY               Bing Webmaster Tools API key (resolved lazily)
  INDEXNOW_KEY                         IndexNow key (resolved lazily when --key is omitted)
`;

function parsePositiveInt(
  raw: string | undefined,
  flagName: string,
): number | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (!/^\d+$/u.test(raw)) {
    throw new Error(
      `Invalid ${flagName}: "${raw}". Expected a positive integer.`,
    );
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < 1) {
    throw new Error(
      `Invalid ${flagName}: "${raw}". Expected a positive integer.`,
    );
  }
  return value;
}

function validateHttpUrl(raw: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid ${label}: "${raw}".`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`${label} must use http:// or https://: "${raw}".`);
  }
  return raw;
}

async function runSitesSubcommand(args: string[]): Promise<void> {
  const { json } = parseJsonOnlyFlags(args, "toolkit bing sites [--json]");
  await bingSitesCommand({ json });
}

type SiteListSubcommand = "queries" | "pages" | "traffic" | "crawl" | "issues";

async function runSiteListSubcommand(
  subcommand: SiteListSubcommand,
  args: string[],
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      site: { type: "string" },
      limit: { type: "string" },
      json: { type: "boolean", default: false },
    },
    allowPositionals: true,
    strict: true,
  });
  const usage = `toolkit bing ${subcommand} --site <site> [--limit <n>] [--json]`;
  if (positionals.length > 0) {
    throw new Error(
      `Unexpected positional argument: ${positionals.join(" ")}. Usage: ${usage}`,
    );
  }
  const site = requireSiteFlag(values.site, usage);
  const limit = parsePositiveInt(values.limit, "--limit");
  const options = { site, limit, json: values.json };

  switch (subcommand) {
    case "queries":
      await bingQueriesCommand(options);
      return;
    case "pages":
      await bingPagesCommand(options);
      return;
    case "traffic":
      await bingTrafficCommand(options);
      return;
    case "crawl":
      await bingCrawlCommand(options);
      return;
    case "issues":
      await bingIssuesCommand(options);
      return;
  }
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
  const usage = "toolkit bing sitemaps --site <site> [--json]";
  if (positionals.length > 0) {
    throw new Error(
      `Unexpected positional argument: ${positionals.join(" ")}. Usage: ${usage}`,
    );
  }
  const site = requireSiteFlag(values.site, usage);
  await bingSitemapsCommand({ site, json: values.json });
}

async function runUrlInfoSubcommand(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      site: { type: "string" },
      json: { type: "boolean", default: false },
    },
    allowPositionals: true,
    strict: true,
  });
  const usage = "toolkit bing url-info --site <site> <url> [--json]";
  const site = requireSiteFlag(values.site, usage);
  const targetUrl = positionals[0];
  if (
    targetUrl === undefined ||
    targetUrl.trim().length === 0 ||
    positionals.length > 1
  ) {
    throw new Error(`Exactly one URL is required. Usage: ${usage}`);
  }
  validateHttpUrl(targetUrl, "URL");
  await bingUrlInfoCommand({ site, url: targetUrl, json: values.json });
}

async function runIndexNowSubcommand(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      host: { type: "string" },
      key: { type: "string" },
      "key-location": { type: "string" },
      sitemap: { type: "string" },
      "no-verify": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
    allowPositionals: true,
    strict: true,
  });

  const usage =
    "toolkit bing indexnow --host <host> [--key <key>] [--sitemap <url>] [--no-verify] [--dry-run] [url...]";
  const host = values.host?.trim();
  if (host === undefined || host.length === 0) {
    throw new Error(`--host is required. Usage: ${usage}`);
  }

  const urls = positionals.filter((entry) => entry.trim().length > 0);
  const sitemapUrl =
    values.sitemap === undefined
      ? undefined
      : validateHttpUrl(values.sitemap, "--sitemap");
  if (sitemapUrl === undefined && urls.length === 0) {
    throw new Error(
      `At least one URL or --sitemap <url> is required. Usage: ${usage}`,
    );
  }
  for (const entry of urls) {
    validateHttpUrl(entry, "URL");
  }
  const keyLocation =
    values["key-location"] === undefined
      ? undefined
      : validateHttpUrl(values["key-location"], "--key-location");

  await bingIndexNowCommand({
    host,
    key: values.key,
    keyLocation,
    urls,
    sitemapUrl,
    verifyKeyFile: !values["no-verify"],
    dryRun: values["dry-run"],
    json: values.json,
  });
}

export async function dispatchBingSubcommand(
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
    case "queries":
    case "pages":
    case "traffic":
    case "crawl":
    case "issues":
      await runSiteListSubcommand(subcommand, args);
      return;
    case "sitemaps":
      await runSitemapsSubcommand(args);
      return;
    case "url-info":
      await runUrlInfoSubcommand(args);
      return;
    case "indexnow":
      await runIndexNowSubcommand(args);
      return;
    default:
      throw new Error(`Unknown bing subcommand: ${subcommand}`);
  }
}

export async function handleBingCommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  try {
    await dispatchBingSubcommand(subcommand, args);
  } catch (error) {
    const rawMessage =
      error instanceof Error ? error.message : "Unknown error occurred";
    let safeMessage = sanitizeBingText(
      rawMessage,
      Bun.env["BING_WEBMASTER_API_KEY"],
    );
    const indexNowKey = Bun.env["INDEXNOW_KEY"];
    if (indexNowKey !== undefined && indexNowKey.length > 0) {
      safeMessage = safeMessage.split(indexNowKey).join("REDACTED");
    }
    console.error(`Error: ${safeMessage}`);
    process.exit(1);
  }
}
