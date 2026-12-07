import { parseArgs } from "node:util";
import { seoCheckCommand, type SeoCommandDeps } from "#commands/seo/index.ts";

const HELP_TEXT = `
toolkit seo - Zero-credential SEO and sitemap auditor

Subcommands:
  check <url-or-pkg> [options]    Audit robots.txt AI policy, /llms.txt, sitemaps, metadata, OG/JSON-LD, and internal links

Options:
  --route <path>                  Route to audit (default: /; non-root audits that single route)
  --limit <n>                     Maximum sitemap URLs to crawl (default: 100)
  --max-links <n>                 Maximum internal <a href> links to verify (default: 50)
  --no-links                      Skip internal broken-link verification
  --no-ai                         Skip per-bot AI robots.txt policy and /llms.txt checks
  --concurrency <n>               Concurrent HTTP checks (1..32, default: 8)
  --dev                           Use package dev server instead of build + preview
  --strict                        Exit non-zero on warnings as well as errors
  --json                          Output structured JSON

Examples:
  toolkit seo check https://sjer.red --limit 50
  toolkit seo check sjer-red --strict
  toolkit seo check ts-mc-docs --dev --route /
`;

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

function parsePositiveInt(
  raw: string | undefined,
  flagName: string,
  defaultValue: number,
  max?: number,
): number {
  if (raw === undefined) return defaultValue;
  if (!/^\d+$/u.test(raw)) {
    throw new Error(
      `Invalid ${flagName}: "${raw}". Expected a positive integer.`,
    );
  }
  const value = Number.parseInt(raw, 10);
  if (value < 1 || (max !== undefined && value > max)) {
    const range = max === undefined ? ">= 1" : `between 1 and ${String(max)}`;
    throw new Error(
      `Invalid ${flagName}: "${raw}". Expected an integer ${range}.`,
    );
  }
  return value;
}

export async function dispatchSeoSubcommand(
  subcommand: string | undefined,
  args: string[],
  deps: SeoCommandDeps = {},
): Promise<void> {
  if (isHelpRequested(subcommand, args)) {
    console.log(HELP_TEXT.trim());
    return;
  }

  if (subcommand !== "check") {
    throw new Error(
      `Unknown seo subcommand: ${subcommand ?? "(none)"}. Expected: check.`,
    );
  }

  const { values, positionals } = parseArgs({
    args,
    options: {
      route: { type: "string" },
      limit: { type: "string" },
      "max-links": { type: "string" },
      "no-links": { type: "boolean", default: false },
      "no-ai": { type: "boolean", default: false },
      concurrency: { type: "string" },
      dev: { type: "boolean", default: false },
      strict: { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
    allowPositionals: true,
    strict: true,
  });

  const target = positionals[0];
  if (target === undefined || positionals.length !== 1) {
    throw new Error(
      "URL or package alias is required. Usage: toolkit seo check <url-or-pkg> [--route /] [--limit 100] [--concurrency 8] [--dev] [--strict] [--json]",
    );
  }

  const limit = parsePositiveInt(values.limit, "--limit", 100);
  const maxLinks = parsePositiveInt(
    values["max-links"],
    "--max-links",
    50,
    500,
  );
  const concurrency = parsePositiveInt(
    values.concurrency,
    "--concurrency",
    8,
    32,
  );

  await seoCheckCommand(
    {
      target,
      route: values.route,
      limit,
      concurrency,
      maxLinks,
      checkLinks: !values["no-links"],
      checkAi: !values["no-ai"],
      dev: values.dev,
      strict: values.strict,
      json: values.json,
    },
    deps,
  );
}

export async function handleSeoCommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  try {
    await dispatchSeoSubcommand(subcommand, args);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown error occurred";
    console.error(`Error: ${message}`);
    process.exit(1);
  }
}
