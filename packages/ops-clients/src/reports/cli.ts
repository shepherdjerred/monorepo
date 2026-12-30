import { parseArgs } from "node:util";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { fetchJson, serviceBaseUrl } from "@shepherdjerred/ops-clients/http.ts";
import type { z } from "zod";
import { reportViews } from "./format.ts";

const REPORTS_HELP = `toolkit reports list [--tab <all|reports|digests|agent-tasks|incidents>] [--schedule <id>] [--mailbox <addr>] [--verdict <clear|changed|attention|pending|inconclusive>] [--delivery <sent|skipped|pending|failed|canceled>] [--has-pr] [--query <text>] [--limit <1..200>] [--url <url>] [--json]
toolkit reports show <runId> [--body] [--url <url>] [--json]
toolkit reports schedules [--freshness <fresh|stale|empty>] [--stream <temporal-report|ops-digest>] [--url <url>] [--json]
toolkit reports digests [--verdict <verdict>] [--delivery <status>] [--limit <1..200>] [--url <url>] [--json]
toolkit reports digests <daily|weekly> <periodKey> [--body] [--url <url>] [--json]

Environment: HUB_URL (defaults to ${APP_HOSTS.hub})`;

const HUB_TIMEOUT_MS = 20_000;

const BASE_OPTIONS = {
  help: { type: "boolean", short: "h", default: false },
  json: { type: "boolean", default: false },
  url: { type: "string" },
} as const;

const TABS = new Set(["all", "reports", "digests", "agent-tasks", "incidents"]);
const VERDICTS = new Set([
  "clear",
  "changed",
  "attention",
  "pending",
  "inconclusive",
]);
const DELIVERIES = new Set([
  "sent",
  "skipped",
  "pending",
  "failed",
  "canceled",
]);
const FRESHNESSES = new Set(["fresh", "stale", "empty"]);
const STREAMS = new Set(["temporal-report", "ops-digest"]);
const DIGEST_KINDS = new Set(["daily", "weekly"]);

function emitLines(lines: readonly string[]): void {
  process.stdout.write(`${lines.join("\n")}\n`);
}

function resolveHubBaseUrl(urlFlag?: string): string {
  return serviceBaseUrl("hub", urlFlag ?? Bun.env["HUB_URL"] ?? APP_HOSTS.hub);
}

function checkChoice(
  raw: string | undefined,
  choices: ReadonlySet<string>,
  flag: string,
): string | undefined {
  if (raw === undefined) return undefined;
  if (!choices.has(raw)) {
    throw new Error(
      `Invalid ${flag} "${raw}": expected one of ${[...choices].join(", ")}.`,
    );
  }
  return raw;
}

function checkLimit(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const parsed = /^\d+$/u.test(raw) ? Number.parseInt(raw, 10) : Number.NaN;
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > 200) {
    throw new Error(`--limit must be an integer 1..200 (got "${raw}").`);
  }
  return parsed;
}

function buildFeedPath(params: {
  tab?: string | undefined;
  scheduleId?: string | undefined;
  mailbox?: string | undefined;
  verdict?: string | undefined;
  delivery?: string | undefined;
  hasPr?: boolean | undefined;
  query?: string | undefined;
  limit?: number | undefined;
}): string {
  const search = new URLSearchParams();
  if (params.tab !== undefined && params.tab !== "all") {
    search.set("tab", params.tab);
  }
  if (params.scheduleId !== undefined && params.scheduleId.trim() !== "") {
    search.set("scheduleId", params.scheduleId.trim());
  }
  if (params.mailbox !== undefined && params.mailbox.trim() !== "") {
    search.set("mailbox", params.mailbox.trim());
  }
  if (params.verdict !== undefined) {
    search.set("verdict", params.verdict);
  }
  if (params.delivery !== undefined) {
    search.set("delivery", params.delivery);
  }
  if (params.hasPr === true) {
    search.set("hasPr", "1");
  }
  if (params.query !== undefined && params.query.trim() !== "") {
    search.set("q", params.query.trim());
  }
  if (params.limit !== undefined) {
    search.set("limit", String(params.limit));
  }
  const qs = search.toString();
  return qs === "" ? "/api/v1/reports/feed" : `/api/v1/reports/feed?${qs}`;
}

async function fetchReportJson<T>(
  urlFlag: string | undefined,
  path: string,
  schema: z.ZodType<T>,
): Promise<T> {
  return fetchJson(
    fetch,
    {
      upstream: "Hub reports",
      url: `${resolveHubBaseUrl(urlFlag)}${path}`,
      timeoutMs: HUB_TIMEOUT_MS,
    },
    schema,
  );
}

function renderResult<T>(
  data: T,
  asJson: boolean,
  format: (value: T) => readonly string[],
): void {
  emitLines(asJson ? [JSON.stringify(data, null, 2)] : format(data));
}

async function runList(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      ...BASE_OPTIONS,
      tab: { type: "string" },
      schedule: { type: "string" },
      mailbox: { type: "string" },
      verdict: { type: "string" },
      delivery: { type: "string" },
      "has-pr": { type: "boolean", default: false },
      query: { type: "string", short: "q" },
      limit: { type: "string" },
    },
    allowPositionals: false,
  });
  if (values.help) {
    emitLines([REPORTS_HELP]);
    return;
  }
  const path = buildFeedPath({
    tab: checkChoice(values.tab, TABS, "--tab"),
    scheduleId: values.schedule,
    mailbox: values.mailbox,
    verdict: checkChoice(values.verdict, VERDICTS, "--verdict"),
    delivery: checkChoice(values.delivery, DELIVERIES, "--delivery"),
    hasPr: values["has-pr"],
    query: values.query,
    limit: checkLimit(values.limit),
  });
  const data = await fetchReportJson(values.url, path, reportViews.feed.schema);
  renderResult(data, values.json, reportViews.feed.format);
}

async function runShow(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      ...BASE_OPTIONS,
      body: { type: "boolean", default: false },
    },
    allowPositionals: true,
  });
  if (values.help) {
    emitLines([REPORTS_HELP]);
    return;
  }
  const runId = (positionals[0] ?? "").trim();
  if (runId === "" || positionals.length !== 1) {
    throw new Error(
      "Usage: toolkit reports show <runId> [--body] [--url <url>] [--json]",
    );
  }
  const data = await fetchReportJson(
    values.url,
    `/api/v1/reports/runs/${encodeURIComponent(runId)}`,
    reportViews.run.schema,
  );
  renderResult(data, values.json, (value) =>
    reportViews.run.format(value, values.body),
  );
}

async function runSchedules(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      ...BASE_OPTIONS,
      freshness: { type: "string" },
      stream: { type: "string" },
    },
    allowPositionals: false,
  });
  if (values.help) {
    emitLines([REPORTS_HELP]);
    return;
  }
  const freshness = checkChoice(values.freshness, FRESHNESSES, "--freshness");
  const stream = checkChoice(values.stream, STREAMS, "--stream");
  const raw = await fetchReportJson(
    values.url,
    "/api/v1/reports/overview",
    reportViews.overview.schema,
  );
  const filtered = raw.schedules.filter(
    (item) =>
      (freshness === undefined || item.freshness === freshness) &&
      (stream === undefined || item.streamKind === stream),
  );
  renderResult(
    { ...raw, schedules: filtered },
    values.json,
    reportViews.overview.format,
  );
}

async function runDigests(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      ...BASE_OPTIONS,
      body: { type: "boolean", default: false },
      verdict: { type: "string" },
      delivery: { type: "string" },
      limit: { type: "string" },
    },
    allowPositionals: true,
  });
  if (values.help) {
    emitLines([REPORTS_HELP]);
    return;
  }
  if (positionals.length === 0) {
    const path = buildFeedPath({
      tab: "digests",
      verdict: checkChoice(values.verdict, VERDICTS, "--verdict"),
      delivery: checkChoice(values.delivery, DELIVERIES, "--delivery"),
      limit: checkLimit(values.limit),
    });
    const data = await fetchReportJson(
      values.url,
      path,
      reportViews.feed.schema,
    );
    renderResult(data, values.json, reportViews.feed.format);
    return;
  }
  if (positionals.length !== 2) {
    throw new Error(
      "Usage: toolkit reports digests [<daily|weekly> <periodKey>] [--body] [--url <url>] [--json]",
    );
  }
  const kind = checkChoice(positionals[0], DIGEST_KINDS, "digest kind");
  const periodKey = (positionals[1] ?? "").trim();
  if (kind === undefined || periodKey === "") {
    throw new Error(
      "Usage: toolkit reports digests <daily|weekly> <periodKey> [--body] [--url <url>] [--json]",
    );
  }
  const data = await fetchReportJson(
    values.url,
    `/api/v1/reports/digests/${encodeURIComponent(kind)}/${encodeURIComponent(periodKey)}`,
    reportViews.digest.schema,
  );
  renderResult(data, values.json, (value) =>
    reportViews.digest.format(value, values.body),
  );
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
      emitLines([REPORTS_HELP]);
      return;
    case "list":
      return runList(args);
    case "show":
      return runShow(args);
    case "schedules":
      return runSchedules(args);
    case "digests":
      return runDigests(args);
    default:
      throw new Error(`Unknown reports subcommand: ${subcommand}`);
  }
}
