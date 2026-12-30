import { parseArgs } from "node:util";
import { createTRPCUntypedClient, httpLink } from "@trpc/client";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import type { z } from "zod";
import { serviceBaseUrl } from "@shepherdjerred/ops-clients/http.ts";
import { testEngineViews } from "./format.ts";

const USAGE_TEXT = `toolkit test-engine summary [--window <7|14|30>] [--trigger <pr|main|nightly|local>] [--url <url>] [--json]
toolkit test-engine runs [--workflow <name>] [--branch <name>] [--status <passed|failed|flaky|cancelled|running>] [--test-class <unit|integration|browser|e2e|smoke|design-audit>] [--trigger <pr|main|nightly|local>] [--limit <1..200>] [--url <url>] [--json]
toolkit test-engine show <runId> [--url <url>] [--json]
toolkit test-engine flaky [--window <7|14|30>] [--workspace <name>] [--runner <runner>] [--limit <1..200>] [--url <url>] [--json]
toolkit test-engine slow [--window <7|14|30>] [--workspace <name>] [--runner <runner>] [--limit <1..200>] [--url <url>] [--json]

Environment: TEST_ENGINE_URL (defaults to ${APP_HOSTS.testEngine})`;

const QUERY_TIMEOUT_MS = 30_000;

const VALID_TRIGGERS = new Set(["pr", "main", "nightly", "local"]);
const VALID_STATUSES = new Set([
  "passed",
  "failed",
  "flaky",
  "cancelled",
  "running",
]);
const VALID_TEST_CLASSES = new Set([
  "unit",
  "integration",
  "browser",
  "e2e",
  "smoke",
  "design-audit",
]);
const VALID_RUNNERS = new Set([
  "vitest",
  "vitest-browser",
  "playwright",
  "go",
  "cargo",
  "dotnet",
  "pytest",
  "swift",
  "junit",
  "other",
]);

function printOutput(lines: readonly string[]): void {
  process.stdout.write(`${lines.join("\n")}\n`);
}

function resolveEndpoint(urlFlag?: string): string {
  const base = serviceBaseUrl(
    "test-engine",
    urlFlag ?? Bun.env["TEST_ENGINE_URL"] ?? APP_HOSTS.testEngine,
  );
  return `${base}/trpc`;
}

type TrpcFetchInit = Omit<RequestInit, "signal"> & {
  signal?: AbortSignal | null | undefined;
};

async function trpcFetchWithTimeout(input: string | URL, init?: TrpcFetchInit) {
  const timeout = AbortSignal.timeout(QUERY_TIMEOUT_MS);
  const signal =
    init?.signal === undefined || init.signal === null
      ? timeout
      : AbortSignal.any([init.signal, timeout]);
  const response = await fetch(input, { ...init, signal });
  return {
    status: response.status,
    ok: response.ok,
    headers: response.headers,
    json: (): Promise<unknown> => response.json(),
    text: () => response.text(),
    body: null,
  };
}

function createClient(urlFlag?: string) {
  return createTRPCUntypedClient({
    links: [
      httpLink({
        url: resolveEndpoint(urlFlag),
        fetch: trpcFetchWithTimeout,
      }),
    ],
  });
}

function parseWindow(raw: string | undefined): 7 | 14 | 30 {
  if (raw === undefined || raw === "14") return 14;
  if (raw === "7") return 7;
  if (raw === "30") return 30;
  throw new Error(`--window must be 7, 14, or 30 (got "${raw}").`);
}

function parseLimit(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  if (!/^\d+$/u.test(raw)) {
    throw new Error(
      `--limit must be an integer between 1 and 200 (got "${raw}").`,
    );
  }
  const num = Number.parseInt(raw, 10);
  if (num < 1 || num > 200) {
    throw new Error(
      `--limit must be an integer between 1 and 200 (got "${raw}").`,
    );
  }
  return num;
}

function parseEnumFlag(
  raw: string | undefined,
  allowed: ReadonlySet<string>,
  flagName: string,
): string | undefined {
  if (raw === undefined) return undefined;
  if (!allowed.has(raw)) {
    throw new Error(
      `Invalid ${flagName} "${raw}": expected one of ${[...allowed].join(", ")}.`,
    );
  }
  return raw;
}

async function queryAndPrint<T>(options: {
  url?: string | undefined;
  json: boolean;
  procedure: string;
  input: Record<string, unknown>;
  schema: z.ZodType<T>;
  format: (data: T) => readonly string[];
}): Promise<void> {
  const client = createClient(options.url);
  const raw: unknown = await client.query(options.procedure, options.input);
  const data = options.schema.parse(raw);
  printOutput(
    options.json ? [JSON.stringify(data, null, 2)] : options.format(data),
  );
}

async function handleSummary(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      help: { type: "boolean", short: "h", default: false },
      json: { type: "boolean", default: false },
      url: { type: "string" },
      window: { type: "string" },
      trigger: { type: "string" },
    },
    allowPositionals: false,
  });
  if (values.help) {
    printOutput([USAGE_TEXT]);
    return;
  }
  const trigger = parseEnumFlag(values.trigger, VALID_TRIGGERS, "--trigger");
  await queryAndPrint({
    url: values.url,
    json: values.json,
    procedure: "overview.summary",
    input: {
      windowDays: parseWindow(values.window),
      ...(trigger === undefined ? {} : { trigger }),
    },
    schema: testEngineViews.summary.schema,
    format: testEngineViews.summary.format,
  });
}

async function handleRuns(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      help: { type: "boolean", short: "h", default: false },
      json: { type: "boolean", default: false },
      url: { type: "string" },
      workflow: { type: "string" },
      branch: { type: "string" },
      status: { type: "string" },
      "test-class": { type: "string" },
      trigger: { type: "string" },
      limit: { type: "string" },
    },
    allowPositionals: false,
  });
  if (values.help) {
    printOutput([USAGE_TEXT]);
    return;
  }
  const status = parseEnumFlag(values.status, VALID_STATUSES, "--status");
  const testClass = parseEnumFlag(
    values["test-class"],
    VALID_TEST_CLASSES,
    "--test-class",
  );
  const trigger = parseEnumFlag(values.trigger, VALID_TRIGGERS, "--trigger");
  const limit = parseLimit(values.limit);
  await queryAndPrint({
    url: values.url,
    json: values.json,
    procedure: "runs.list",
    input: {
      ...(values.workflow !== undefined && values.workflow !== ""
        ? { workflow: values.workflow }
        : {}),
      ...(values.branch !== undefined && values.branch !== ""
        ? { branch: values.branch }
        : {}),
      ...(status === undefined ? {} : { status }),
      ...(testClass === undefined ? {} : { testClass }),
      ...(trigger === undefined ? {} : { trigger }),
      ...(limit === undefined ? {} : { limit }),
    },
    schema: testEngineViews.runs.schema,
    format: testEngineViews.runs.format,
  });
}

async function handleShow(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      help: { type: "boolean", short: "h", default: false },
      json: { type: "boolean", default: false },
      url: { type: "string" },
    },
    allowPositionals: true,
  });
  if (values.help) {
    printOutput([USAGE_TEXT]);
    return;
  }
  const runId = (positionals[0] ?? "").trim();
  if (runId === "" || positionals.length !== 1) {
    throw new Error(
      "Usage: toolkit test-engine show <runId> [--url <url>] [--json]",
    );
  }
  await queryAndPrint({
    url: values.url,
    json: values.json,
    procedure: "runs.detail",
    input: { id: runId },
    schema: testEngineViews.detail.schema,
    format: testEngineViews.detail.format,
  });
}

async function handleTestQuery(
  args: string[],
  procedure: "flakes.list" | "tests.slowest",
): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      help: { type: "boolean", short: "h", default: false },
      json: { type: "boolean", default: false },
      url: { type: "string" },
      window: { type: "string" },
      workspace: { type: "string" },
      runner: { type: "string" },
      limit: { type: "string" },
    },
    allowPositionals: false,
  });
  if (values.help) {
    printOutput([USAGE_TEXT]);
    return;
  }
  const runner = parseEnumFlag(values.runner, VALID_RUNNERS, "--runner");
  const limit = parseLimit(values.limit);
  const input = {
    windowDays: parseWindow(values.window),
    ...(values.workspace !== undefined && values.workspace !== ""
      ? { workspace: values.workspace }
      : {}),
    ...(runner === undefined ? {} : { runner }),
    ...(limit === undefined ? {} : { limit }),
  };
  if (procedure === "flakes.list") {
    await queryAndPrint({
      url: values.url,
      json: values.json,
      procedure,
      input,
      schema: testEngineViews.flaky.schema,
      format: testEngineViews.flaky.format,
    });
    return;
  }
  await queryAndPrint({
    url: values.url,
    json: values.json,
    procedure,
    input,
    schema: testEngineViews.slow.schema,
    format: testEngineViews.slow.format,
  });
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
      printOutput([USAGE_TEXT]);
      return;
    case "summary":
      return handleSummary(args);
    case "runs":
      return handleRuns(args);
    case "show":
      return handleShow(args);
    case "flaky":
      return handleTestQuery(args, "flakes.list");
    case "slow":
      return handleTestQuery(args, "tests.slowest");
    default:
      throw new Error(`Unknown test-engine subcommand: ${subcommand}`);
  }
}
