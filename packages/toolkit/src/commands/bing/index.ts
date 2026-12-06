import { resolveCredentials } from "#lib/credentials.ts";
import {
  BingWebmasterClient,
  resolveBingSiteUrl,
  type BingCrawlIssue,
  type BingCrawlStat,
  type BingFeed,
  type BingPageStat,
  type BingQueryStat,
  type BingSite,
  type BingTrafficStat,
  type BingUrlInfo,
} from "@shepherdjerred/ops-clients/web-insights/bing-client.ts";
import {
  extractSitemapUrls,
  submitIndexNow,
  type IndexNowSubmitResult,
} from "#lib/bing/indexnow.ts";
import { formatJson } from "#lib/output/formatter.ts";

export type BingCommandOptions = {
  readonly json?: boolean | undefined;
  readonly client?: BingWebmasterClient | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
};

export type BingSiteListOptions = BingCommandOptions & {
  readonly site: string;
  readonly limit?: number | undefined;
};

export type BingUrlInfoOptions = BingCommandOptions & {
  readonly site: string;
  readonly url: string;
};

export type BingIndexNowCommandOptions = {
  readonly host: string;
  readonly key?: string | undefined;
  readonly keyLocation?: string | undefined;
  readonly urls?: readonly string[] | undefined;
  readonly sitemapUrl?: string | undefined;
  readonly verifyKeyFile?: boolean | undefined;
  readonly dryRun?: boolean | undefined;
  readonly json?: boolean | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
};

async function getBingClient(
  options: BingCommandOptions,
): Promise<BingWebmasterClient> {
  if (options.client !== undefined) {
    return options.client;
  }
  await resolveCredentials(["BING_WEBMASTER_API_KEY"]);
  const apiKey = Bun.env["BING_WEBMASTER_API_KEY"];
  if (apiKey === undefined || apiKey.trim().length === 0) {
    throw new Error(
      "BING_WEBMASTER_API_KEY is not set. Configure it in 1Password or the environment.",
    );
  }
  return new BingWebmasterClient({ apiKey, fetchImpl: options.fetchImpl });
}

async function resolveVerifiedBingSite(
  client: BingWebmasterClient,
  siteInput: string,
): Promise<string> {
  const sites = await client.getUserSites();
  return resolveBingSiteUrl(siteInput, sites);
}

function escapeCell(value: string): string {
  return value.replaceAll("|", String.raw`\|`).replaceAll("\n", " ");
}

function applyLimit<T>(items: readonly T[], limit?: number): readonly T[] {
  return limit === undefined ? items : items.slice(0, limit);
}

function formatTable(
  title: string,
  headers: readonly string[],
  rows: readonly (readonly string[])[],
  emptyMessage: string,
): string {
  const lines: string[] = [title, ""];
  if (rows.length === 0) {
    lines.push(emptyMessage);
    return lines.join("\n");
  }
  lines.push(`| ${headers.join(" | ")} |`);
  lines.push(`| ${headers.map(() => "---").join(" | ")} |`);
  for (const row of rows) {
    lines.push(`| ${row.map((cell) => escapeCell(cell)).join(" | ")} |`);
  }
  return lines.join("\n");
}

function formatSitesMarkdown(sites: readonly BingSite[]): string {
  return formatTable(
    "## Bing Webmaster Sites",
    ["Site URL", "Verified"],
    sites.map((site) => [site.url, String(site.isVerified)]),
    "No sites found.",
  );
}

function formatQueriesMarkdown(
  siteUrl: string,
  rows: readonly BingQueryStat[],
): string {
  return formatTable(
    `## Bing Query Stats: ${siteUrl}`,
    ["Date", "Query", "Clicks", "Impressions", "Avg Click Pos", "Avg Imp Pos"],
    rows.map((row) => [
      row.date,
      row.query,
      String(row.clicks),
      String(row.impressions),
      row.avgClickPosition.toFixed(1),
      row.avgImpressionPosition.toFixed(1),
    ]),
    "No query statistics found.",
  );
}

function formatPagesMarkdown(
  siteUrl: string,
  rows: readonly BingPageStat[],
): string {
  return formatTable(
    `## Bing Page Stats: ${siteUrl}`,
    ["Date", "Page", "Clicks", "Impressions", "Avg Click Pos", "Avg Imp Pos"],
    rows.map((row) => [
      row.date,
      row.page,
      String(row.clicks),
      String(row.impressions),
      row.avgClickPosition.toFixed(1),
      row.avgImpressionPosition.toFixed(1),
    ]),
    "No page statistics found.",
  );
}

function formatTrafficMarkdown(
  siteUrl: string,
  rows: readonly BingTrafficStat[],
): string {
  return formatTable(
    `## Bing Traffic Stats: ${siteUrl}`,
    ["Date", "Clicks", "Impressions"],
    rows.map((row) => [row.date, String(row.clicks), String(row.impressions)]),
    "No traffic statistics found.",
  );
}

function formatCrawlMarkdown(
  siteUrl: string,
  rows: readonly BingCrawlStat[],
): string {
  return formatTable(
    `## Bing Crawl Stats: ${siteUrl}`,
    ["Date", "Crawled", "Errors", "In Index", "In Links"],
    rows.map((row) => [
      row.date,
      String(row.crawledPages),
      String(row.crawlErrors),
      String(row.inIndex),
      String(row.inLinks),
    ]),
    "No crawl statistics found.",
  );
}

function formatIssuesMarkdown(
  siteUrl: string,
  rows: readonly BingCrawlIssue[],
): string {
  return formatTable(
    `## Bing Crawl Issues: ${siteUrl}`,
    ["URL", "HTTP", "Issues", "In Links", "Last Crawled"],
    rows.map((row) => [
      row.url,
      String(row.httpCode),
      String(row.issues),
      String(row.inLinks),
      row.lastCrawled ?? "n/a",
    ]),
    "No crawl issues found.",
  );
}

function formatFeedsMarkdown(
  siteUrl: string,
  feeds: readonly BingFeed[],
): string {
  return formatTable(
    `## Bing Sitemaps: ${siteUrl}`,
    ["URL", "Type", "Status", "URLs", "Last Crawled"],
    feeds.map((feed) => [
      feed.url,
      feed.type ?? "unknown",
      feed.status ?? "unknown",
      String(feed.urlCount),
      feed.lastCrawled ?? "n/a",
    ]),
    "No sitemaps found.",
  );
}

function formatUrlInfoMarkdown(siteUrl: string, info: BingUrlInfo): string {
  const lines: string[] = [
    `## Bing URL Info`,
    "",
    `- **Site:** ${siteUrl}`,
    `- **URL:** ${info.url}`,
    `- **HTTP Status:** ${String(info.httpStatus)}`,
    `- **Is Page:** ${String(info.isPage)}`,
    `- **Document Size:** ${String(info.documentSize)}`,
    `- **Child URLs:** ${String(info.totalChildUrlCount)}`,
    `- **Anchors:** ${String(info.anchorCount)}`,
    `- **Discovered:** ${info.discoveryDate ?? "n/a"}`,
    `- **Last Crawled:** ${info.lastCrawledDate ?? "n/a"}`,
  ];
  return lines.join("\n");
}

function formatIndexNowMarkdown(result: IndexNowSubmitResult): string {
  const lines: string[] = [
    `## IndexNow Submission (${result.status})`,
    "",
    `- **Host:** ${result.host}`,
    `- **Key Location:** ${result.keyLocation}`,
    `- **Key Verified:** ${String(result.keyVerified)}`,
    `- **URLs:** ${String(result.submittedCount)}`,
    `- **Result:** ${result.message}`,
  ];
  return lines.join("\n");
}

export async function bingSitesCommand(
  options: BingCommandOptions = {},
): Promise<void> {
  const client = await getBingClient(options);
  const sites = await client.getUserSites();
  console.log(
    options.json === true ? formatJson(sites) : formatSitesMarkdown(sites),
  );
}

export async function bingQueriesCommand(
  options: BingSiteListOptions,
): Promise<void> {
  const client = await getBingClient(options);
  const siteUrl = await resolveVerifiedBingSite(client, options.site);
  const rows = applyLimit(await client.getQueryStats(siteUrl), options.limit);
  console.log(
    options.json === true
      ? formatJson({ siteUrl, rows })
      : formatQueriesMarkdown(siteUrl, rows),
  );
}

export async function bingPagesCommand(
  options: BingSiteListOptions,
): Promise<void> {
  const client = await getBingClient(options);
  const siteUrl = await resolveVerifiedBingSite(client, options.site);
  const rows = applyLimit(await client.getPageStats(siteUrl), options.limit);
  console.log(
    options.json === true
      ? formatJson({ siteUrl, rows })
      : formatPagesMarkdown(siteUrl, rows),
  );
}

export async function bingTrafficCommand(
  options: BingSiteListOptions,
): Promise<void> {
  const client = await getBingClient(options);
  const siteUrl = await resolveVerifiedBingSite(client, options.site);
  const rows = applyLimit(
    await client.getRankAndTrafficStats(siteUrl),
    options.limit,
  );
  console.log(
    options.json === true
      ? formatJson({ siteUrl, rows })
      : formatTrafficMarkdown(siteUrl, rows),
  );
}

export async function bingCrawlCommand(
  options: BingSiteListOptions,
): Promise<void> {
  const client = await getBingClient(options);
  const siteUrl = await resolveVerifiedBingSite(client, options.site);
  const rows = applyLimit(await client.getCrawlStats(siteUrl), options.limit);
  console.log(
    options.json === true
      ? formatJson({ siteUrl, rows })
      : formatCrawlMarkdown(siteUrl, rows),
  );
}

export async function bingIssuesCommand(
  options: BingSiteListOptions,
): Promise<void> {
  const client = await getBingClient(options);
  const siteUrl = await resolveVerifiedBingSite(client, options.site);
  const rows = applyLimit(await client.getCrawlIssues(siteUrl), options.limit);
  console.log(
    options.json === true
      ? formatJson({ siteUrl, rows })
      : formatIssuesMarkdown(siteUrl, rows),
  );
}

export async function bingSitemapsCommand(
  options: BingSiteListOptions,
): Promise<void> {
  const client = await getBingClient(options);
  const siteUrl = await resolveVerifiedBingSite(client, options.site);
  const sitemaps = await client.getFeeds(siteUrl);
  console.log(
    options.json === true
      ? formatJson({ siteUrl, sitemaps })
      : formatFeedsMarkdown(siteUrl, sitemaps),
  );
}

export async function bingUrlInfoCommand(
  options: BingUrlInfoOptions,
): Promise<void> {
  const client = await getBingClient(options);
  const siteUrl = await resolveVerifiedBingSite(client, options.site);
  const info = await client.getUrlInfo(siteUrl, options.url);
  console.log(
    options.json === true
      ? formatJson({ siteUrl, ...info })
      : formatUrlInfoMarkdown(siteUrl, info),
  );
}

export async function bingIndexNowCommand(
  options: BingIndexNowCommandOptions,
): Promise<void> {
  let key = options.key?.trim();
  if (key === undefined || key.length === 0) {
    await resolveCredentials(["INDEXNOW_KEY"]);
    key = Bun.env["INDEXNOW_KEY"]?.trim();
  }
  if (key === undefined || key.length === 0) {
    throw new Error(
      "INDEXNOW_KEY is required when --key is not supplied. Configure it in 1Password or pass --key.",
    );
  }

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const collectedUrls: string[] = [...(options.urls ?? [])];
  if (options.sitemapUrl !== undefined) {
    const sitemapUrls = await extractSitemapUrls(options.sitemapUrl, fetchImpl);
    collectedUrls.push(...sitemapUrls);
  }

  const result = await submitIndexNow({
    host: options.host,
    key,
    keyLocation: options.keyLocation,
    urlList: collectedUrls,
    verifyKeyFile: options.verifyKeyFile ?? true,
    dryRun: options.dryRun ?? false,
    fetchImpl,
  });

  console.log(
    options.json === true ? formatJson(result) : formatIndexNowMarkdown(result),
  );
}
