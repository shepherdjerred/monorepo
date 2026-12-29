import { z } from "zod";
import {
  formatBytes,
  type Figure,
  type Severity,
} from "@shepherdjerred/console-ui";
import { searchText, zodSearch } from "@shepherdjerred/console-client";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";

export const ChartKindSchema = z.enum(["first-party", "upstream"]);
export type ChartKind = z.infer<typeof ChartKindSchema>;

export type CatalogFilter = "all" | "first-party" | "upstream";

export type ChartSortKey = "name" | "releases" | "size" | "published";
export type ChartSortDirection = "asc" | "desc";
export type ChartSort = {
  readonly key: ChartSortKey;
  readonly direction: ChartSortDirection;
};

export const DEFAULT_CHART_SORT: ChartSort = {
  key: "name",
  direction: "asc",
};

export const CHARTS_REPO_URL = APP_HOSTS.charts;

export const FixtureModeSchema = z.enum(["demo", "empty"]);
export type FixtureMode = z.infer<typeof FixtureModeSchema>;

export const ChartReleaseViewSchema = z.object({
  name: z.string(),
  version: z.string(),
  appVersion: z.string(),
  apiVersion: z.string(),
  description: z.string(),
  urls: z.array(z.string()).readonly(),
  digest: z.string(),
  created: z.string(),
  sizeBytes: z.number(),
  contentFingerprint: z.string().nullable(),
});
export type ChartReleaseView = z.infer<typeof ChartReleaseViewSchema>;

export const ChartSummaryItemSchema = z.object({
  name: z.string(),
  kind: ChartKindSchema,
  latestVersion: z.string(),
  latestAppVersion: z.string(),
  description: z.string(),
  releaseCount: z.number(),
  totalBytes: z.number(),
  latestDigest: z.string(),
  latestContentFingerprint: z.string().nullable(),
  latestCreated: z.string(),
  latestUrl: z.string(),
  releases: z.array(ChartReleaseViewSchema).readonly(),
});
export type ChartSummaryItem = z.infer<typeof ChartSummaryItemSchema>;

export const CatalogSummarySchema = z.object({
  chartCount: z.number(),
  releaseCount: z.number(),
  totalBytes: z.number(),
  quotaBytes: z.number(),
  catalogRevision: z.number(),
  charts: z.array(ChartSummaryItemSchema).readonly(),
});
export type CatalogSummary = z.infer<typeof CatalogSummarySchema>;

export type CatalogCounts = Readonly<Record<CatalogFilter, number>>;

const FIRST_PARTY_VERSION_RE = /^2\.0\.0-(\d+)$/u;

export function isFirstPartyVersion(version: string): boolean {
  return FIRST_PARTY_VERSION_RE.test(version);
}

export function computeCatalogCounts(
  charts: readonly ChartSummaryItem[],
): CatalogCounts {
  let firstParty = 0;
  let upstream = 0;
  for (const chart of charts) {
    if (chart.kind === "first-party") {
      firstParty += 1;
    } else {
      upstream += 1;
    }
  }
  return {
    all: charts.length,
    "first-party": firstParty,
    upstream,
  };
}

export function filterCharts(
  charts: readonly ChartSummaryItem[],
  filter: CatalogFilter,
  rawQuery: string,
): ChartSummaryItem[] {
  const query = rawQuery.trim().toLowerCase();
  return charts.filter((chart) => {
    if (filter !== "all" && chart.kind !== filter) {
      return false;
    }
    if (query === "") {
      return true;
    }
    const matchesTopLevel =
      chart.name.toLowerCase().includes(query) ||
      chart.description.toLowerCase().includes(query) ||
      chart.latestVersion.toLowerCase().includes(query) ||
      chart.latestAppVersion.toLowerCase().includes(query) ||
      chart.latestDigest.toLowerCase().includes(query) ||
      (chart.latestContentFingerprint?.toLowerCase().includes(query) ?? false);
    return (
      matchesTopLevel ||
      chart.releases.some(
        (release) =>
          release.version.toLowerCase().includes(query) ||
          release.digest.toLowerCase().includes(query) ||
          (release.contentFingerprint?.toLowerCase().includes(query) ?? false),
      )
    );
  });
}

export function latestBuildSummary(charts: readonly ChartSummaryItem[]): {
  readonly version: string;
  readonly hint?: string;
} {
  let bestBuild = -1;
  let bestVersion = "—";
  let bestChartName: string | undefined;

  for (const chart of charts) {
    const match = FIRST_PARTY_VERSION_RE.exec(chart.latestVersion);
    if (match === null) continue;
    const num = Number.parseInt(match[1] ?? "", 10);
    if (Number.isSafeInteger(num) && num > bestBuild) {
      bestBuild = num;
      bestVersion = chart.latestVersion;
      bestChartName = chart.name;
    }
  }

  return bestChartName === undefined
    ? { version: bestVersion }
    : { version: bestVersion, hint: bestChartName };
}

export function quotaMeterState(
  totalBytes: number,
  quotaBytes: number,
): {
  readonly severity: Severity;
  readonly percentText: string;
} {
  if (quotaBytes <= 0) {
    return { severity: "unknown", percentText: "0%" };
  }
  const ratio = (totalBytes / quotaBytes) * 100;
  const severity: Severity =
    ratio >= 90 ? "error" : ratio >= 75 ? "warning" : "ok";
  const percentText =
    ratio > 0 && ratio < 1 ? "<1%" : `${String(Math.round(ratio))}%`;
  return { severity, percentText };
}

export function shortDigest(digest: string): string {
  return digest.slice(0, 12);
}

export function shortFingerprint(fingerprint: string | null): string | null {
  if (fingerprint === null || fingerprint === "") {
    return null;
  }
  const clean = fingerprint.startsWith("sha256:")
    ? fingerprint.slice("sha256:".length)
    : fingerprint;
  return clean.slice(0, 12);
}

/**
 * The catalog route's search. Every key is optional; a value that fails its
 * schema (an unknown `kind`, say) is dropped, so the page falls back to its
 * default for that key. Every output also parses as input, so the page can
 * validate the search the route already validated.
 */
export const validateCatalogSearch = zodSearch({
  q: searchText,
  kind: ChartKindSchema,
  fixture: FixtureModeSchema,
  /** `?expand=a,b`: the charts whose release rows start open. */
  expand: searchText,
  /** `?chart=<name>`: open the detail sheet for this chart. */
  chart: searchText,
});
export type CatalogSearch = ReturnType<typeof validateCatalogSearch>;

/** The chart names in `?expand=a,b`. */
export function expandedNamesOf(expand = ""): Set<string> {
  return new Set(
    expand
      .split(",")
      .map((name) => name.trim())
      .filter((name) => name !== ""),
  );
}

/**
 * The search the URL keeps while the page is open: the filter, trimmed
 * query, optional selected chart, minus their defaults, and the fixture.
 * `expand` only seeds the first render, so it is not written back.
 */
export function catalogSearchFor(input: {
  readonly query: string;
  readonly filter: CatalogFilter;
  readonly fixture: FixtureMode | null;
  readonly chart?: string | null;
}): CatalogSearch {
  const query = input.query.trim();
  const chart = input.chart?.trim() ?? "";
  return {
    ...(input.fixture === null ? {} : { fixture: input.fixture }),
    ...(input.filter === "all" ? {} : { kind: input.filter }),
    ...(query === "" ? {} : { q: query }),
    ...(chart === "" ? {} : { chart }),
  };
}

export function nextChartSort(
  current: ChartSort,
  key: ChartSortKey,
): ChartSort {
  if (current.key === key) {
    return {
      key,
      direction: current.direction === "asc" ? "desc" : "asc",
    };
  }
  return {
    key,
    direction: key === "name" ? "asc" : "desc",
  };
}

export function sortCharts(
  charts: readonly ChartSummaryItem[],
  sort: ChartSort,
): ChartSummaryItem[] {
  const factor = sort.direction === "asc" ? 1 : -1;
  return charts.toSorted((a, b) => {
    let cmp = 0;
    switch (sort.key) {
      case "name":
        cmp = a.name.localeCompare(b.name, undefined, { numeric: true });
        break;
      case "releases":
        cmp = a.releaseCount - b.releaseCount;
        break;
      case "size":
        cmp = a.totalBytes - b.totalBytes;
        break;
      case "published":
        cmp = Date.parse(a.latestCreated) - Date.parse(b.latestCreated);
        if (Number.isNaN(cmp)) {
          cmp = a.latestCreated.localeCompare(b.latestCreated);
        }
        break;
    }
    if (cmp !== 0) {
      return cmp * factor;
    }
    return a.name.localeCompare(b.name, undefined, { numeric: true });
  });
}

export function chartsDocumentTitle(
  filter: CatalogFilter,
  selectedChartName?: string | null,
): string {
  if (
    selectedChartName !== undefined &&
    selectedChartName !== null &&
    selectedChartName !== ""
  ) {
    return `${selectedChartName} · Charts`;
  }
  switch (filter) {
    case "first-party":
      return "First-party · Charts";
    case "upstream":
      return "Upstream mirrors · Charts";
    case "all":
      return "Catalog · Charts";
  }
}

const SAFE_SHELL_TOKEN_RE = /^[\w.:/@+-]+$/u;

function shellQuote(value: string): string {
  if (SAFE_SHELL_TOKEN_RE.test(value)) {
    return value;
  }
  return `'${value.replaceAll("'", String.raw`'\''`)}'`;
}

export function buildHelmRepoAddCommand(
  repoUrl: string = CHARTS_REPO_URL,
): string {
  return `helm repo add homelab ${shellQuote(repoUrl)} && helm repo update`;
}

export function buildHelmPullCommand(
  name: string,
  version: string,
  repoUrl: string = CHARTS_REPO_URL,
): string {
  return `helm pull ${shellQuote(name)} --repo ${shellQuote(repoUrl)} --version ${shellQuote(version)}`;
}

export function buildHelmShowValuesCommand(
  name: string,
  version: string,
  repoUrl: string = CHARTS_REPO_URL,
): string {
  return `helm show values ${shellQuote(name)} --repo ${shellQuote(repoUrl)} --version ${shellQuote(version)}`;
}

export function buildChartMetadataCurlCommand(
  name: string,
  version: string,
  repoUrl: string = CHARTS_REPO_URL,
): string {
  const base = repoUrl.replace(/\/+$/u, "");
  return `curl -fsSL ${shellQuote(`${base}/api/charts/${encodeURIComponent(name)}/${encodeURIComponent(version)}`)}`;
}

export function buildChartCliCommands(
  name: string,
  version: string,
  repoUrl: string = CHARTS_REPO_URL,
): readonly { readonly label: string; readonly command: string }[] {
  return [
    {
      label: "Pull archive",
      command: buildHelmPullCommand(name, version, repoUrl),
    },
    {
      label: "Show values",
      command: buildHelmShowValuesCommand(name, version, repoUrl),
    },
    {
      label: "Fetch metadata",
      command: buildChartMetadataCurlCommand(name, version, repoUrl),
    },
    { label: "Add repository", command: buildHelmRepoAddCommand(repoUrl) },
  ];
}

export function buildCatalogFigures(
  summary: CatalogSummary | null,
  counts: CatalogCounts,
): readonly Figure[] {
  if (summary === null) {
    return [
      { label: "Charts", value: "—" },
      { label: "Releases", value: "—" },
      { label: "Latest build", value: "—" },
      { label: "Storage", value: "—" },
    ];
  }
  const latestBuild = latestBuildSummary(summary.charts);
  const quota = quotaMeterState(summary.totalBytes, summary.quotaBytes);
  return [
    {
      label: "Charts",
      value: summary.chartCount,
      hint: `${String(counts["first-party"])} first-party · ${String(counts.upstream)} upstream`,
    },
    {
      label: "Releases",
      value: summary.releaseCount,
      hint: "immutable archives",
    },
    {
      label: "Latest build",
      value: latestBuild.version,
      ...(latestBuild.hint === undefined ? {} : { hint: latestBuild.hint }),
    },
    {
      label: "Storage",
      value: formatBytes(summary.totalBytes),
      hint: `of ${formatBytes(summary.quotaBytes)}`,
      severity: quota.severity,
    },
  ];
}

export function parseCatalogSummary(raw: unknown): CatalogSummary {
  return CatalogSummarySchema.parse(raw);
}
