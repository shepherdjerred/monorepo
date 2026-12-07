import { resolveCredentials } from "#lib/credentials.ts";
import {
  GscClient,
  resolveSiteUrl,
} from "@shepherdjerred/ops-clients/web-insights/gsc-client.ts";
import type {
  GscDataState,
  GscDimension,
  GscDimensionFilter,
  GscSearchType,
  GscSite,
  GscSitemap,
  SearchAnalyticsRow,
  UrlInspectionResponse,
} from "@shepherdjerred/ops-clients/web-insights/gsc-schemas.ts";
import { formatJson } from "#lib/output/formatter.ts";

export type GscCommandOptions = {
  readonly json?: boolean | undefined;
  readonly client?: GscClient | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
};

export type GscQueryCommandOptions = GscCommandOptions & {
  readonly site: string;
  readonly startDate: string;
  readonly endDate: string;
  readonly dimensions?: readonly GscDimension[] | undefined;
  readonly filters?: readonly GscDimensionFilter[] | undefined;
  readonly type?: GscSearchType | undefined;
  readonly state?: GscDataState | undefined;
  readonly limit?: number | undefined;
  readonly startRow?: number | undefined;
};

export type GscInspectCommandOptions = GscCommandOptions & {
  readonly site: string;
  readonly url: string;
  readonly languageCode?: string | undefined;
};

export type GscSitemapsCommandOptions = GscCommandOptions & {
  readonly site: string;
  readonly feedpath?: string | undefined;
};

async function getGscClient(options: GscCommandOptions): Promise<GscClient> {
  if (options.client !== undefined) {
    return options.client;
  }
  await resolveCredentials(["GSC_SERVICE_ACCOUNT_JSON"]);
  const raw = Bun.env["GSC_SERVICE_ACCOUNT_JSON"];
  if (raw === undefined || raw.trim().length === 0) {
    throw new Error(
      "GSC_SERVICE_ACCOUNT_JSON is not set. Configure it in 1Password or the environment.",
    );
  }
  return new GscClient({
    serviceAccountKey: raw,
    fetchImpl: options.fetchImpl,
  });
}

async function resolveVerifiedSite(
  client: GscClient,
  siteInput: string,
): Promise<string> {
  const sites = await client.listSites();
  return resolveSiteUrl(siteInput, sites);
}

function formatSitesMarkdown(sites: readonly GscSite[]): string {
  const lines: string[] = ["## Google Search Console Sites", ""];
  if (sites.length === 0) {
    lines.push("No accessible sites found.");
    return lines.join("\n");
  }
  lines.push("| Site URL | Permission Level |");
  lines.push("| --- | --- |");
  for (const site of sites) {
    lines.push(`| ${site.siteUrl} | ${site.permissionLevel} |`);
  }
  return lines.join("\n");
}

function formatPercent(value: number): string {
  return `${(value * 100).toFixed(2)}%`;
}

function escapeCell(value: string): string {
  return value.replaceAll("|", String.raw`\|`).replaceAll("\n", " ");
}

function formatQueryMarkdown(
  siteUrl: string,
  options: GscQueryCommandOptions,
  rows: readonly SearchAnalyticsRow[],
): string {
  const dims = options.dimensions ?? [];
  const lines: string[] = [
    `## GSC Search Analytics: ${siteUrl}`,
    "",
    `- **Range:** ${options.startDate} to ${options.endDate}`,
    `- **Type:** ${options.type ?? "web"} | **State:** ${options.state ?? "final"} | **Rows:** ${String(rows.length)}`,
    "",
  ];
  if (rows.length === 0) {
    lines.push("No rows returned for this query.");
    return lines.join("\n");
  }

  const headers = [...dims, "clicks", "impressions", "ctr", "position"];
  lines.push(`| ${headers.join(" | ")} |`);
  lines.push(`| ${headers.map(() => "---").join(" | ")} |`);

  for (const row of rows) {
    const keys = dims.map((_, index) => escapeCell(row.keys?.[index] ?? ""));
    const metrics = [
      String(row.clicks),
      String(row.impressions),
      formatPercent(row.ctr),
      row.position.toFixed(2),
    ];
    lines.push(`| ${[...keys, ...metrics].join(" | ")} |`);
  }
  return lines.join("\n");
}

function formatIndexStatusLines(
  indexStatus: NonNullable<
    UrlInspectionResponse["inspectionResult"]["indexStatusResult"]
  >,
): string[] {
  const entries: readonly (readonly [string, string | undefined])[] = [
    ["Verdict", indexStatus.verdict],
    ["Coverage", indexStatus.coverageState],
    ["Indexing State", indexStatus.indexingState],
    ["Robots.txt", indexStatus.robotsTxtState],
    ["Page Fetch", indexStatus.pageFetchState],
    ["Last Crawl", indexStatus.lastCrawlTime],
    ["Crawled As", indexStatus.crawledAs],
    ["Google Canonical", indexStatus.googleCanonical],
    ["User Canonical", indexStatus.userCanonical],
  ];
  const lines: string[] = ["", "### Index Status"];
  for (const [label, value] of entries) {
    if (value !== undefined) {
      lines.push(`- **${label}:** ${value}`);
    }
  }
  return lines;
}

function formatInspectionMarkdown(
  siteUrl: string,
  url: string,
  result: UrlInspectionResponse,
): string {
  const indexStatus = result.inspectionResult.indexStatusResult;
  const mobile = result.inspectionResult.mobileUsabilityResult;
  const rich = result.inspectionResult.richResultsResult;
  const lines: string[] = [
    `## GSC URL Inspection`,
    "",
    `- **Site:** ${siteUrl}`,
    `- **URL:** ${url}`,
  ];
  if (result.inspectionResult.inspectionResultLink !== undefined) {
    lines.push(
      `- **Console Link:** ${result.inspectionResult.inspectionResultLink}`,
    );
  }
  if (indexStatus !== undefined) {
    lines.push(...formatIndexStatusLines(indexStatus));
  }
  if (mobile?.verdict !== undefined) {
    lines.push("", `### Mobile Usability: ${mobile.verdict}`);
  }
  if (rich?.verdict !== undefined) {
    lines.push("", `### Rich Results: ${rich.verdict}`);
  }
  return lines.join("\n");
}

function formatSitemapEntry(sitemap: GscSitemap): string[] {
  const lines: string[] = [
    `- **${sitemap.path}**`,
    `  - Type: ${sitemap.type ?? "unknown"} | Pending: ${String(sitemap.isPending ?? false)} | Errors: ${String(sitemap.errors ?? 0)} | Warnings: ${String(sitemap.warnings ?? 0)}`,
  ];
  if (
    sitemap.lastSubmitted !== undefined ||
    sitemap.lastDownloaded !== undefined
  ) {
    lines.push(
      `  - Submitted: ${sitemap.lastSubmitted ?? "n/a"} | Downloaded: ${sitemap.lastDownloaded ?? "n/a"}`,
    );
  }
  if (sitemap.contents !== undefined && sitemap.contents.length > 0) {
    for (const content of sitemap.contents) {
      lines.push(
        `  - Content (${content.type ?? "web"}): submitted=${String(content.submitted ?? "0")}, indexed=${String(content.indexed ?? "0")}`,
      );
    }
  }
  return lines;
}

function formatSitemapsMarkdown(
  siteUrl: string,
  sitemaps: readonly GscSitemap[],
): string {
  const lines: string[] = [`## GSC Sitemaps: ${siteUrl}`, ""];
  if (sitemaps.length === 0) {
    lines.push("No sitemaps found.");
    return lines.join("\n");
  }
  for (const sitemap of sitemaps) {
    lines.push(...formatSitemapEntry(sitemap));
  }
  return lines.join("\n");
}

export async function gscSitesCommand(
  options: GscCommandOptions = {},
): Promise<void> {
  const client = await getGscClient(options);
  const sites = await client.listSites();
  console.log(
    options.json === true ? formatJson(sites) : formatSitesMarkdown(sites),
  );
}

export async function gscQueryCommand(
  options: GscQueryCommandOptions,
): Promise<void> {
  const client = await getGscClient(options);
  const siteUrl = await resolveVerifiedSite(client, options.site);
  const dimensionFilterGroups =
    options.filters !== undefined && options.filters.length > 0
      ? [{ groupType: "and" as const, filters: options.filters }]
      : undefined;

  const response = await client.querySearchAnalytics(siteUrl, {
    startDate: options.startDate,
    endDate: options.endDate,
    dimensions: options.dimensions,
    dimensionFilterGroups,
    type: options.type,
    dataState: options.state,
    rowLimit: options.limit,
    startRow: options.startRow,
  });

  if (options.json === true) {
    console.log(
      formatJson({
        siteUrl,
        startDate: options.startDate,
        endDate: options.endDate,
        ...response,
      }),
    );
    return;
  }

  console.log(formatQueryMarkdown(siteUrl, options, response.rows));
}

export async function gscInspectCommand(
  options: GscInspectCommandOptions,
): Promise<void> {
  const client = await getGscClient(options);
  const siteUrl = await resolveVerifiedSite(client, options.site);
  const result = await client.inspectUrl(
    siteUrl,
    options.url,
    options.languageCode,
  );
  console.log(
    options.json === true
      ? formatJson({ siteUrl, url: options.url, ...result })
      : formatInspectionMarkdown(siteUrl, options.url, result),
  );
}

export async function gscSitemapsCommand(
  options: GscSitemapsCommandOptions,
): Promise<void> {
  const client = await getGscClient(options);
  const siteUrl = await resolveVerifiedSite(client, options.site);

  if (options.feedpath !== undefined) {
    const sitemap = await client.getSitemap(siteUrl, options.feedpath);
    console.log(
      options.json === true
        ? formatJson({ siteUrl, sitemap })
        : formatSitemapsMarkdown(siteUrl, [sitemap]),
    );
    return;
  }

  const sitemaps = await client.listSitemaps(siteUrl);
  console.log(
    options.json === true
      ? formatJson({ siteUrl, sitemaps })
      : formatSitemapsMarkdown(siteUrl, sitemaps),
  );
}
