import { parseArgs } from "node:util";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import {
  fetchJson,
  serviceBaseUrl,
  type Fetch,
} from "@shepherdjerred/ops-clients/http.ts";
import { renovateViews } from "./format.ts";

const USAGE_TEXT = `toolkit renovate status [--url <url>] [--json]
toolkit renovate list [--state <open|pending|rate-limited|error|all>] [--url <url>] [--json]
toolkit renovate show <branch-or-pr> [--url <url>] [--json]

Environment: OPS_DASHBOARD_URL (defaults to ${APP_HOSTS.hub})`;

const COMMON_OPTIONS = {
  help: { type: "boolean", short: "h", default: false },
  json: { type: "boolean", default: false },
  url: { type: "string" },
} as const;

const REQUEST_TIMEOUT_MS = 15_000;

type CliDeps = {
  fetch?: Fetch;
  write?: (line: string) => void;
};

function emitLines(lines: readonly string[], deps?: CliDeps): void {
  const write =
    deps?.write ?? ((line: string) => process.stdout.write(`${line}\n`));
  for (const line of lines) write(line);
}

function resolveHubUrl(urlFlag?: string): string {
  return serviceBaseUrl(
    "renovate",
    urlFlag ?? Bun.env["OPS_DASHBOARD_URL"] ?? APP_HOSTS.hub,
  );
}

async function fetchRenovateFacet(urlFlag?: string, deps?: CliDeps) {
  const baseUrl = resolveHubUrl(urlFlag);
  return fetchJson(
    deps?.fetch ?? fetch,
    {
      upstream: "hub-renovate",
      url: `${baseUrl}/api/v1/ops/facets/renovate`,
      timeoutMs: REQUEST_TIMEOUT_MS,
    },
    renovateViews.envelopeSchema,
  );
}

async function handleStatus(args: string[], deps?: CliDeps): Promise<void> {
  const { values } = parseArgs({
    args,
    options: COMMON_OPTIONS,
    allowPositionals: false,
  });
  if (values.help) {
    emitLines([USAGE_TEXT], deps);
    return;
  }
  const envelope = await fetchRenovateFacet(values.url, deps);
  emitLines(
    values.json
      ? [JSON.stringify(envelope, null, 2)]
      : renovateViews.formatStatus(envelope),
    deps,
  );
}

async function handleList(args: string[], deps?: CliDeps): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      ...COMMON_OPTIONS,
      state: { type: "string", default: "all" },
    },
    allowPositionals: false,
  });
  if (values.help) {
    emitLines([USAGE_TEXT], deps);
    return;
  }
  const state = values.state.trim();
  if (!renovateViews.validStateFilters.has(state)) {
    throw new Error(
      `Invalid --state "${state}": expected one of open, pending, rate-limited, error, all.`,
    );
  }
  const envelope = await fetchRenovateFacet(values.url, deps);
  if (envelope.data === null) {
    throw new Error("Renovate facet data is currently unavailable from Hub.");
  }
  const items = renovateViews.filterItems(envelope.data.items, state);
  emitLines(
    values.json
      ? [JSON.stringify(items, null, 2)]
      : renovateViews.formatList(items),
    deps,
  );
}

async function handleShow(args: string[], deps?: CliDeps): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: COMMON_OPTIONS,
    allowPositionals: true,
  });
  if (values.help) {
    emitLines([USAGE_TEXT], deps);
    return;
  }
  const target = (positionals[0] ?? "").trim();
  if (target === "" || positionals.length !== 1) {
    throw new Error(
      "Usage: toolkit renovate show <branch-or-pr> [--url <url>] [--json]",
    );
  }
  const envelope = await fetchRenovateFacet(values.url, deps);
  if (envelope.data === null) {
    throw new Error("Renovate facet data is currently unavailable from Hub.");
  }
  const item = renovateViews.findItem(envelope.data.items, target);
  emitLines(
    values.json
      ? [JSON.stringify(item, null, 2)]
      : renovateViews.formatShow(item),
    deps,
  );
}

export async function cli(
  subcommand: string | undefined,
  args: string[],
  deps?: CliDeps,
): Promise<void> {
  switch (subcommand) {
    case undefined:
    case "":
    case "--help":
    case "-h":
    case "help":
      emitLines([USAGE_TEXT], deps);
      return;
    case "status":
      return handleStatus(args, deps);
    case "list":
      return handleList(args, deps);
    case "show":
      return handleShow(args, deps);
    default:
      throw new Error(`Unknown renovate subcommand: ${subcommand}`);
  }
}
