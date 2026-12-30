import { parseArgs } from "node:util";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import type { z } from "zod";
import { bearer, serviceBaseUrl } from "@shepherdjerred/ops-clients/http.ts";
import {
  CiCachePurgeResponseSchema,
  CiCacheSummarySchema,
  readCiCacheError,
  renderEntryLines,
  renderNamespaceLine,
  renderPurgeLines,
  renderSummaryLines,
  type CiCacheSummary,
} from "./format.ts";

const HELP_TEXT = `toolkit ci-cache summary [--url <url>] [--json]
toolkit ci-cache namespaces [--url <url>] [--json]
toolkit ci-cache entries [--namespace <ns>] [--sort largest|recent] [--limit <n>] [--url <url>] [--json]
toolkit ci-cache purge <namespace> [--batch-size <n>] [--execute] [--confirm-namespace <ns>] [--url <url>] [--json]

Safety: purge defaults to dry-run (dryRun: true). Pass --execute --confirm-namespace <namespace> to delete a batch.
Environment: CI_CACHE_URL (defaults to ${APP_HOSTS.ciCache}), TURBO_TOKEN (Bearer token for purge)`;

const COMMON_FLAGS = {
  help: { type: "boolean", short: "h", default: false },
  json: { type: "boolean", default: false },
  url: { type: "string" },
} as const;

const TIMEOUT_MS = 15_000;
const NAMESPACE_PATTERN = /^[\w:.-]+$/u;

function writeLines(lines: readonly string[]): void {
  for (const line of lines) process.stdout.write(`${line}\n`);
}

function resolveCiCacheUrl(urlFlag?: string): string {
  return serviceBaseUrl(
    "ci-cache",
    urlFlag ?? Bun.env["CI_CACHE_URL"] ?? APP_HOSTS.ciCache,
  );
}

function resolveTurboToken(): string {
  const token = Bun.env["TURBO_TOKEN"]?.trim();
  if (token === undefined || token === "") {
    throw new Error(
      "TURBO_TOKEN is required for ci-cache purge (sent as Authorization: Bearer).",
    );
  }
  return token;
}

function parsePositiveInt(raw: string, flagName: string): number {
  if (!/^\d+$/u.test(raw)) {
    throw new Error(`${flagName} must be a positive integer (got "${raw}").`);
  }
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${flagName} must be a positive integer (got "${raw}").`);
  }
  return parsed;
}

function assertValidPurgeNamespace(namespace: string): void {
  if (
    namespace === "" ||
    namespace.length > 128 ||
    namespace.toLowerCase() === "all" ||
    namespace.includes("*") ||
    namespace.includes("..") ||
    !NAMESPACE_PATTERN.test(namespace)
  ) {
    throw new Error(
      `Invalid purge namespace "${namespace}": must be a single non-wildcard namespace matching [A-Za-z0-9:_.-] (not "all" or "*").`,
    );
  }
}

async function fetchCiCacheJson<T>(
  baseUrl: string,
  path: string,
  schema: z.ZodType<T>,
  init?: RequestInit,
): Promise<T> {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(await readCiCacheError(response));
  const payload: unknown = await response.json();
  return schema.parse(payload);
}

async function loadSummary(urlFlag?: string): Promise<CiCacheSummary> {
  return fetchCiCacheJson(
    resolveCiCacheUrl(urlFlag),
    "/api/summary",
    CiCacheSummarySchema,
  );
}

async function runSummaryView(
  args: string[],
  selectJson: (summary: CiCacheSummary) => unknown,
  formatText: (summary: CiCacheSummary) => readonly string[],
): Promise<void> {
  const { values } = parseArgs({
    args,
    options: COMMON_FLAGS,
    allowPositionals: false,
  });
  if (values.help) {
    writeLines([HELP_TEXT]);
    return;
  }
  const summary = await loadSummary(values.url);
  writeLines(
    values.json
      ? [JSON.stringify(selectJson(summary), null, 2)]
      : formatText(summary),
  );
}

async function runSummary(args: string[]): Promise<void> {
  await runSummaryView(args, (summary) => summary, renderSummaryLines);
}

async function runNamespaces(args: string[]): Promise<void> {
  await runSummaryView(
    args,
    (summary) => summary.namespaces,
    (summary) =>
      summary.namespaces.length === 0
        ? ["No namespaces found."]
        : summary.namespaces.map(renderNamespaceLine),
  );
}

async function runEntries(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      ...COMMON_FLAGS,
      namespace: { type: "string" },
      sort: { type: "string", default: "largest" },
      limit: { type: "string" },
    },
    allowPositionals: false,
  });
  if (values.help) {
    writeLines([HELP_TEXT]);
    return;
  }
  if (values.sort !== "largest" && values.sort !== "recent") {
    throw new Error(
      `Invalid --sort value "${values.sort}": expected "largest" or "recent".`,
    );
  }
  const limit =
    values.limit === undefined
      ? undefined
      : parsePositiveInt(values.limit, "--limit");
  const summary = await loadSummary(values.url);
  const source =
    values.sort === "recent" ? summary.recentEntries : summary.largestEntries;
  const nsFilter = values.namespace?.trim();
  const filtered =
    nsFilter === undefined || nsFilter === ""
      ? source
      : source.filter((entry) => entry.namespace === nsFilter);
  const entries = limit === undefined ? filtered : filtered.slice(0, limit);
  if (values.json) {
    writeLines([JSON.stringify(entries, null, 2)]);
    return;
  }
  writeLines(renderEntryLines(entries));
}

async function runPurge(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      ...COMMON_FLAGS,
      "batch-size": { type: "string" },
      execute: { type: "boolean", default: false },
      "dry-run": { type: "boolean" },
      "confirm-namespace": { type: "string" },
    },
    allowPositionals: true,
    allowNegative: true,
  });
  if (values.help) {
    writeLines([HELP_TEXT]);
    return;
  }
  if (positionals.length !== 1) {
    throw new Error(
      "Usage: toolkit ci-cache purge <namespace> [--batch-size <n>] [--execute] [--confirm-namespace <ns>] [--url <url>] [--json]",
    );
  }
  const namespace = (positionals[0] ?? "").trim();
  assertValidPurgeNamespace(namespace);
  if (values.execute && values["dry-run"] === true) {
    throw new Error("Cannot combine --execute with --dry-run.");
  }
  const dryRun = !(values.execute || values["dry-run"] === false);
  const confirmNamespace = values["confirm-namespace"]?.trim();
  if (!dryRun && confirmNamespace !== namespace) {
    throw new Error(
      `Refusing to execute purge without matching --confirm-namespace ${namespace}.`,
    );
  }
  const batchSize =
    values["batch-size"] === undefined
      ? undefined
      : parsePositiveInt(values["batch-size"], "--batch-size");
  const token = resolveTurboToken();
  const body = {
    namespace,
    dryRun,
    ...(confirmNamespace === undefined ? {} : { confirmNamespace }),
    ...(batchSize === undefined ? {} : { batchSize }),
  };
  const result = await fetchCiCacheJson(
    resolveCiCacheUrl(values.url),
    "/api/admin/purge",
    CiCachePurgeResponseSchema,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...bearer(token),
      },
      body: JSON.stringify(body),
    },
  );
  if (values.json) {
    writeLines([JSON.stringify(result, null, 2)]);
    return;
  }
  writeLines(renderPurgeLines(result));
}

export async function cli(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  switch (subcommand) {
    case undefined:
    case "":
    case "--help":
    case "-h":
    case "help":
      writeLines([HELP_TEXT]);
      return;
    case "summary":
      return runSummary(args);
    case "namespaces":
      return runNamespaces(args);
    case "entries":
      return runEntries(args);
    case "purge":
      return runPurge(args);
    default:
      throw new Error(`Unknown ci-cache subcommand: ${subcommand}`);
  }
}
