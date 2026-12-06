import { parseArgs } from "node:util";
import {
  perfCwvCommand,
  perfHistoryCommand,
  perfLocalCommand,
  perfPsiCommand,
  type PerfCommandDeps,
} from "#commands/perf/index.ts";
import { resolveCredentials } from "#lib/credentials.ts";
import type { CruxFormFactor } from "@shepherdjerred/ops-clients/web-insights/crux.ts";
import { parseMinScores } from "#lib/perf/local-lighthouse.ts";
import {
  PSI_CATEGORIES,
  type PsiCategory,
  type PsiStrategy,
} from "@shepherdjerred/ops-clients/web-insights/psi.ts";

const HELP_TEXT = `
toolkit perf - PageSpeed Insights, CrUX Core Web Vitals, and local Lighthouse

Subcommands:
  psi <url> [options]                    Run Google PageSpeed Insights (Lighthouse + CrUX)
  cwv <url-or-origin> [options]          Query Chrome UX Report (CrUX) Core Web Vitals
  history <url-or-origin> [options]      Query CrUX 25-week History API trends
  local <pkg-or-url> [route] [options]   Run local Lighthouse (zero credentials; preview mode by default)

Options (psi):
  --strategy <mobile|desktop>            Default: mobile
  --categories <list>                    Comma-separated: performance,accessibility,best-practices,seo
  --json                                 Output structured JSON

Options (cwv / history):
  --origin                               Query at origin level instead of URL level
  --form-factor <phone|desktop|tablet|all>  Default: all
  --fallback-origin                      Retry at origin level if URL-level data returns 404
  --weeks <n>                            (history) Number of weeks (1..40, default: 25)
  --json                                 Output structured JSON

Options (local):
  --preset <mobile|desktop>              Default: mobile
  --dev                                  Use package dev server instead of build + preview
  --categories <list>                    Comma-separated Lighthouse categories
  --html <file>                          Write HTML Lighthouse report to file
  --min-score <pairs>                    Fail if scores are below thresholds (e.g. performance=90,seo=95)
  --json                                 Output structured JSON

Credentials:
  GOOGLE_WEB_INSIGHTS_API_KEY            Resolved lazily for psi, cwv, and history (never for local)
`;

export type PerfHandlerDeps = PerfCommandDeps & {
  resolveCredentialsImpl?:
    | ((names: readonly string[]) => Promise<void>)
    | undefined;
  env?: Record<string, string | undefined> | undefined;
};

function isHelpRequested(
  subcommand: string | undefined,
  args: readonly string[],
): boolean {
  return (
    subcommand === undefined ||
    subcommand.length === 0 ||
    subcommand === "--help" ||
    subcommand === "-h" ||
    args.includes("--help") ||
    args.includes("-h")
  );
}

function parseStrategy(raw: string | undefined, flagName: string): PsiStrategy {
  if (raw === undefined) return "mobile";
  if (raw === "mobile" || raw === "desktop") return raw;
  throw new Error(
    `Invalid ${flagName}: "${raw}". Expected "mobile" or "desktop".`,
  );
}

function parseCategories(raw: string | undefined): readonly PsiCategory[] {
  if (raw === undefined) return PSI_CATEGORIES;
  const parts = raw
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) {
    throw new Error(
      `Invalid --categories "${raw}". Allowed: ${PSI_CATEGORIES.join(", ")}.`,
    );
  }
  const result: PsiCategory[] = [];
  for (const part of parts) {
    const matched = PSI_CATEGORIES.find((cat) => cat === part);
    if (matched === undefined) {
      throw new Error(
        `Unknown category "${part}". Allowed: ${PSI_CATEGORIES.join(", ")}.`,
      );
    }
    if (!result.includes(matched)) {
      result.push(matched);
    }
  }
  return result;
}

function parseFormFactor(raw: string | undefined): CruxFormFactor | undefined {
  if (raw === undefined || raw.toLowerCase() === "all") return undefined;
  switch (raw.toLowerCase()) {
    case "phone":
      return "PHONE";
    case "desktop":
      return "DESKTOP";
    case "tablet":
      return "TABLET";
    default:
      throw new Error(
        `Invalid --form-factor "${raw}". Expected phone, desktop, tablet, or all.`,
      );
  }
}

function parseWeeks(raw: string | undefined): number {
  if (raw === undefined) return 25;
  if (!/^\d+$/u.test(raw)) {
    throw new Error(`Invalid --weeks "${raw}". Expected an integer 1..40.`);
  }
  const weeks = Number.parseInt(raw, 10);
  if (weeks < 1 || weeks > 40) {
    throw new Error(`Invalid --weeks "${raw}". Expected an integer 1..40.`);
  }
  return weeks;
}

function assertHttpUrl(value: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error(
      `Invalid ${label} "${value}": expected a valid http(s) URL.`,
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      `Invalid ${label} "${value}": expected http:// or https:// URL.`,
    );
  }
  return parsed.toString();
}

async function resolveApiKey(deps: PerfHandlerDeps): Promise<string> {
  const env = deps.env ?? Bun.env;
  const ambient = env["GOOGLE_WEB_INSIGHTS_API_KEY"];
  if (ambient !== undefined && ambient.length > 0) {
    return ambient;
  }
  const resolver = deps.resolveCredentialsImpl ?? resolveCredentials;
  await resolver(["GOOGLE_WEB_INSIGHTS_API_KEY"]);
  const resolved = env["GOOGLE_WEB_INSIGHTS_API_KEY"];
  if (resolved === undefined || resolved.length === 0) {
    throw new Error(
      "GOOGLE_WEB_INSIGHTS_API_KEY is not set after credential resolution.",
    );
  }
  return resolved;
}

async function runPsiSubcommand(
  args: string[],
  deps: PerfHandlerDeps,
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      strategy: { type: "string" },
      categories: { type: "string" },
      json: { type: "boolean", default: false },
    },
    allowPositionals: true,
    strict: true,
  });
  const target = positionals[0];
  if (target === undefined || positionals.length !== 1) {
    throw new Error(
      "URL is required. Usage: toolkit perf psi <url> [--strategy mobile|desktop] [--categories ...] [--json]",
    );
  }
  const url = assertHttpUrl(target, "URL");
  const strategy = parseStrategy(values.strategy, "--strategy");
  const categories = parseCategories(values.categories);
  const apiKey = await resolveApiKey(deps);
  await perfPsiCommand(
    { url, apiKey, strategy, categories, json: values.json },
    deps,
  );
}

async function runCruxSubcommand(
  mode: "cwv" | "history",
  args: string[],
  deps: PerfHandlerDeps,
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      origin: { type: "boolean", default: false },
      "form-factor": { type: "string" },
      "fallback-origin": { type: "boolean", default: false },
      ...(mode === "history" ? { weeks: { type: "string" } } : {}),
      json: { type: "boolean", default: false },
    },
    allowPositionals: true,
    strict: true,
  });
  const target = positionals[0];
  if (target === undefined || positionals.length !== 1) {
    throw new Error(
      `URL or origin is required. Usage: toolkit perf ${mode} <url-or-origin> [--origin] [--form-factor phone|desktop|tablet|all] [--fallback-origin]${mode === "history" ? " [--weeks 25]" : ""} [--json]`,
    );
  }
  const url = assertHttpUrl(target, "URL or origin");
  const formFactor = parseFormFactor(values["form-factor"]);
  const weeks =
    mode === "history"
      ? parseWeeks(typeof values.weeks === "string" ? values.weeks : undefined)
      : 25;
  const apiKey = await resolveApiKey(deps);

  if (mode === "cwv") {
    await perfCwvCommand(
      {
        target: url,
        apiKey,
        originMode: values.origin,
        formFactor,
        fallbackOrigin: values["fallback-origin"],
        json: values.json,
      },
      deps,
    );
    return;
  }

  await perfHistoryCommand(
    {
      target: url,
      apiKey,
      originMode: values.origin,
      formFactor,
      fallbackOrigin: values["fallback-origin"],
      weeks,
      json: values.json,
    },
    deps,
  );
}

async function runLocalSubcommand(
  args: string[],
  deps: PerfHandlerDeps,
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      preset: { type: "string" },
      dev: { type: "boolean", default: false },
      categories: { type: "string" },
      html: { type: "string" },
      "min-score": { type: "string" },
      json: { type: "boolean", default: false },
    },
    allowPositionals: true,
    strict: true,
  });
  const target = positionals[0];
  if (target === undefined || positionals.length > 2) {
    throw new Error(
      "Package alias or URL is required. Usage: toolkit perf local <pkg-or-url> [route] [--preset mobile|desktop] [--dev] [--categories ...] [--html <file>] [--min-score ...] [--json]",
    );
  }
  const route = positionals[1];
  const preset = parseStrategy(values.preset, "--preset");
  const categories =
    values.categories === undefined
      ? undefined
      : parseCategories(values.categories);
  const minScores =
    values["min-score"] === undefined
      ? undefined
      : parseMinScores(values["min-score"]);

  await perfLocalCommand(
    {
      target,
      route,
      preset,
      dev: values.dev,
      categories,
      htmlOutPath: values.html,
      minScores,
      json: values.json,
    },
    deps,
  );
}

export async function dispatchPerfSubcommand(
  subcommand: string | undefined,
  args: string[],
  deps: PerfHandlerDeps = {},
): Promise<void> {
  if (subcommand === undefined || isHelpRequested(subcommand, args)) {
    console.log(HELP_TEXT.trim());
    return;
  }

  switch (subcommand) {
    case "psi":
      await runPsiSubcommand(args, deps);
      return;
    case "cwv":
      await runCruxSubcommand("cwv", args, deps);
      return;
    case "history":
      await runCruxSubcommand("history", args, deps);
      return;
    case "local":
      await runLocalSubcommand(args, deps);
      return;
    default:
      throw new Error(
        `Unknown perf subcommand: ${subcommand}. Expected: psi, cwv, history, local.`,
      );
  }
}

export async function handlePerfCommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  try {
    await dispatchPerfSubcommand(subcommand, args);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown error occurred";
    console.error(`Error: ${message}`);
    process.exit(1);
  }
}
