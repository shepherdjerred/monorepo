import { parseArgs } from "node:util";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { z } from "zod";
import { bearer, serviceBaseUrl } from "@shepherdjerred/ops-clients/http.ts";
import {
  CatalogSummaryResponseSchema,
  ChartListResponseSchema,
  ChartReleaseViewSchema,
  formatApiError,
  formatBytes,
  formatReleaseLine,
  printLine,
  printReleaseDetail,
  UnyankResponseSchema,
  YankResponseSchema,
} from "./format.ts";

const HELP_TEXT = `toolkit charts list [--query <q>] [--url <url>] [--json]
toolkit charts show <name> [version] [--url <url>] [--json]
toolkit charts summary [--url <url>] [--json]
toolkit charts yank <name> <version> [--reason <text>] [--execute] [--force] [--url <url>] [--json]
toolkit charts unyank <name> <version> [--execute] [--url <url>] [--json]

Safety: yank and unyank default to dry-run (dryRun: true). Pass --execute (or --no-dry-run) to mutate.
Environment: CHARTS_URL (defaults to ${APP_HOSTS.charts}), CHARTS_YANK_TOKEN (Bearer token for yank/unyank)`;

const BASE_OPTIONS = {
  help: { type: "boolean", short: "h", default: false },
  json: { type: "boolean", default: false },
  url: { type: "string" },
} as const;

const REQUEST_TIMEOUT_MS = 15_000;

function resolveBaseUrl(urlOverride?: string): string {
  return serviceBaseUrl(
    "charts",
    urlOverride ?? Bun.env["CHARTS_URL"] ?? APP_HOSTS.charts,
  );
}

function resolveYankToken(): string {
  const token = Bun.env["CHARTS_YANK_TOKEN"]?.trim();
  if (token === undefined || token === "") {
    throw new Error(
      "CHARTS_YANK_TOKEN is required for chart yank/unyank (separate Bearer token from upload Basic auth).",
    );
  }
  return token;
}

function resolveDryRun(
  execute: boolean,
  dryRunFlag: boolean | undefined,
): boolean {
  if (execute && dryRunFlag === true) {
    throw new Error("Cannot combine --execute with --dry-run.");
  }
  return !(execute || dryRunFlag === false);
}

async function requestChartsApi<T>(
  baseUrl: string,
  path: string,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<T> {
  const res = await fetch(`${baseUrl}${path}`, {
    ...init,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!res.ok) throw new Error(await formatApiError(res));
  const data: unknown = await res.json();
  return schema.parse(data);
}

async function runList(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      ...BASE_OPTIONS,
      query: { type: "string", short: "q" },
    },
    allowPositionals: false,
  });
  if (values.help) {
    printLine(HELP_TEXT);
    return;
  }
  const needle = values.query?.trim().toLowerCase();
  const grouped = await requestChartsApi(
    resolveBaseUrl(values.url),
    "/api/charts",
    ChartListResponseSchema,
  );
  const entries = Object.entries(grouped)
    .filter(([name, releases]) => {
      if (needle === undefined || needle === "") return true;
      if (name.toLowerCase().includes(needle)) return true;
      return releases.some((rel) =>
        `${rel.version} ${rel.appVersion} ${rel.description}`
          .toLowerCase()
          .includes(needle),
      );
    })
    .toSorted(([a], [b]) => a.localeCompare(b));

  if (values.json) {
    printLine(JSON.stringify(Object.fromEntries(entries), null, 2));
    return;
  }
  if (entries.length === 0) {
    printLine("No charts matched.");
    return;
  }
  for (const [name, releases] of entries) {
    const latest = releases[0];
    if (latest === undefined) continue;
    printLine(
      `${name} latest=${latest.version} app=${latest.appVersion} releases=${String(releases.length)} size=${formatBytes(latest.sizeBytes)}`,
    );
    if (latest.description !== "") printLine(`  ${latest.description}`);
  }
}

async function runShow(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: BASE_OPTIONS,
    allowPositionals: true,
  });
  if (values.help) {
    printLine(HELP_TEXT);
    return;
  }
  if (positionals.length === 0 || positionals.length > 2) {
    throw new Error(
      "Usage: toolkit charts show <name> [version] [--url <url>] [--json]",
    );
  }
  const [name = "", version] = positionals;
  const baseUrl = resolveBaseUrl(values.url);
  if (version !== undefined) {
    const release = await requestChartsApi(
      baseUrl,
      `/api/charts/${encodeURIComponent(name)}/${encodeURIComponent(version)}`,
      ChartReleaseViewSchema,
    );
    if (values.json) printLine(JSON.stringify(release, null, 2));
    else printReleaseDetail(release);
    return;
  }
  const releases = await requestChartsApi(
    baseUrl,
    `/api/charts/${encodeURIComponent(name)}`,
    z.array(ChartReleaseViewSchema),
  );
  if (values.json) {
    printLine(JSON.stringify(releases, null, 2));
    return;
  }
  printLine(`${name} (${String(releases.length)} release(s))`);
  for (const rel of releases) printLine(`  ${formatReleaseLine(rel)}`);
}

async function runSummary(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: BASE_OPTIONS,
    allowPositionals: false,
  });
  if (values.help) {
    printLine(HELP_TEXT);
    return;
  }
  const summary = await requestChartsApi(
    resolveBaseUrl(values.url),
    "/api/summary",
    CatalogSummaryResponseSchema,
  );
  if (values.json) {
    printLine(JSON.stringify(summary, null, 2));
    return;
  }
  const pct =
    summary.quotaBytes > 0
      ? ((summary.totalBytes / summary.quotaBytes) * 100).toFixed(1)
      : "0.0";
  printLine(
    `Charts: ${String(summary.chartCount)}  Releases: ${String(summary.releaseCount)}  Revision: ${String(summary.catalogRevision)}`,
  );
  printLine(
    `Storage: ${formatBytes(summary.totalBytes)} / ${formatBytes(summary.quotaBytes)} (${pct}%)`,
  );
  for (const chart of summary.charts) {
    printLine(
      `  ${chart.name} [${chart.kind}] latest=${chart.latestVersion} releases=${String(chart.releaseCount)} size=${formatBytes(chart.totalBytes)}`,
    );
  }
}

async function runYank(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      ...BASE_OPTIONS,
      reason: { type: "string" },
      execute: { type: "boolean", default: false },
      "dry-run": { type: "boolean" },
      force: { type: "boolean", default: false },
    },
    allowPositionals: true,
    allowNegative: true,
  });
  if (values.help) {
    printLine(HELP_TEXT);
    return;
  }
  if (positionals.length !== 2) {
    throw new Error(
      "Usage: toolkit charts yank <name> <version> [--reason <text>] [--execute] [--force] [--url <url>] [--json]",
    );
  }
  const [name = "", version = ""] = positionals;
  const dryRun = resolveDryRun(values.execute, values["dry-run"]);
  const token = resolveYankToken();
  const payload = {
    dryRun,
    force: values.force,
    ...(values.reason === undefined ? {} : { reason: values.reason }),
  };
  const result = await requestChartsApi(
    resolveBaseUrl(values.url),
    `/api/charts/${encodeURIComponent(name)}/${encodeURIComponent(version)}/yank`,
    YankResponseSchema,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...bearer(token),
      },
      body: JSON.stringify(payload),
    },
  );
  if (values.json) {
    printLine(JSON.stringify(result, null, 2));
    return;
  }
  const mode = result.dryRun ? "[DRY-RUN] " : "";
  const state = result.dryRun
    ? result.alreadyYanked
      ? "already yanked"
      : result.blocked
        ? "blocked by active references"
        : "would yank"
    : result.alreadyYanked
      ? "already yanked"
      : "yanked";
  printLine(
    `${mode}${result.chart}@${result.version}: ${state} (archive preserved: ${result.archiveFilename})`,
  );
  if (result.reason !== undefined) printLine(`  reason=${result.reason}`);
  if (result.activeReferences.length > 0) {
    const refs = result.activeReferences
      .map((r) => `${r.source}:${r.target}`)
      .join(", ");
    printLine(`  activeReferences=${refs}`);
  }
}

async function runUnyank(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      ...BASE_OPTIONS,
      execute: { type: "boolean", default: false },
      "dry-run": { type: "boolean" },
    },
    allowPositionals: true,
    allowNegative: true,
  });
  if (values.help) {
    printLine(HELP_TEXT);
    return;
  }
  if (positionals.length !== 2) {
    throw new Error(
      "Usage: toolkit charts unyank <name> <version> [--execute] [--url <url>] [--json]",
    );
  }
  const [name = "", version = ""] = positionals;
  const dryRun = resolveDryRun(values.execute, values["dry-run"]);
  const token = resolveYankToken();
  const result = await requestChartsApi(
    resolveBaseUrl(values.url),
    `/api/charts/${encodeURIComponent(name)}/${encodeURIComponent(version)}/unyank`,
    UnyankResponseSchema,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...bearer(token),
      },
      body: JSON.stringify({ dryRun }),
    },
  );
  if (values.json) {
    printLine(JSON.stringify(result, null, 2));
    return;
  }
  const mode = result.dryRun ? "[DRY-RUN] " : "";
  const state = result.dryRun
    ? result.alreadyActive
      ? "already active"
      : "would unyank"
    : result.alreadyActive
      ? "already active"
      : "unyanked";
  printLine(
    `${mode}${result.chart}@${result.version}: ${state} (${result.archiveFilename})`,
  );
}

const CHARTS_ACTIONS: Readonly<
  Record<string, (args: string[]) => Promise<void>>
> = {
  list: runList,
  show: runShow,
  summary: runSummary,
  yank: runYank,
  unyank: runUnyank,
};

const HELP_FLAGS = new Set(["", "--help", "-h", "help"]);

export async function handleChartsCommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  if (subcommand === undefined || HELP_FLAGS.has(subcommand)) {
    printLine(HELP_TEXT);
    return;
  }
  const handler = CHARTS_ACTIONS[subcommand];
  if (handler === undefined) {
    throw new Error(`Unknown charts subcommand: ${subcommand}`);
  }
  await handler(args);
}
