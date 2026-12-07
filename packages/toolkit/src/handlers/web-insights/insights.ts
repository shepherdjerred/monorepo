import { parseArgs } from "node:util";
import { insightsReportCommand } from "#commands/insights/index.ts";
import { isWebInsightsHelpRequested } from "#handlers/web-insights/args.ts";
import type { BuildInsightsReportDeps } from "#lib/web-insights/report-types.ts";

const HELP_TEXT = `
toolkit insights - Unified cross-source web insights diagnosis

Subcommands:
  report <site> [options]    Join GSC, Bing, Cloudflare Edge/AI bots, Analytics, and SEO check

Options:
  --days <1..90>             Lookback window in days (default: 28)
  --skip-seo                 Skip the live SEO/AI-readiness crawl
  --analytics-url <url>      Override ANALYTICS_URL for first-party analytics
  --json                     Output structured JSON
  -h, --help                 Show this help message

Examples:
  toolkit insights report sjer.red
  toolkit insights report scout-for-lol.com --days 14
  toolkit insights report docs.ts-mc.net --skip-seo --json
`;

function parseDaysFlag(raw: string | undefined): number {
  if (raw === undefined) {
    return 28;
  }
  if (!/^\d+$/u.test(raw)) {
    throw new Error(
      `Invalid --days: "${raw}". Expected an integer between 1 and 90.`,
    );
  }
  const value = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(value) || value < 1 || value > 90) {
    throw new Error(
      `Invalid --days: "${raw}". Expected an integer between 1 and 90.`,
    );
  }
  return value;
}

export async function dispatchInsightsSubcommand(
  subcommand: string | undefined,
  args: string[],
  deps?: BuildInsightsReportDeps,
): Promise<void> {
  if (isWebInsightsHelpRequested(subcommand, args)) {
    console.log(HELP_TEXT.trim());
    return;
  }

  if (subcommand !== "report") {
    throw new Error(
      `Unknown insights subcommand: ${subcommand ?? "(none)"}. Expected: report.`,
    );
  }

  const { values, positionals } = parseArgs({
    args,
    options: {
      days: { type: "string" },
      "skip-seo": { type: "boolean", default: false },
      "analytics-url": { type: "string" },
      json: { type: "boolean", default: false },
    },
    allowPositionals: true,
    strict: true,
  });

  const site = positionals[0];
  if (
    site === undefined ||
    site.trim().length === 0 ||
    positionals.length !== 1
  ) {
    throw new Error(
      "Site domain or alias is required. Usage: toolkit insights report <site> [--days 28] [--skip-seo] [--json]",
    );
  }

  await insightsReportCommand(
    {
      site: site.trim(),
      days: parseDaysFlag(values.days),
      skipSeo: values["skip-seo"],
      analyticsUrl: values["analytics-url"],
      json: values.json,
    },
    deps,
  );
}

export async function handleInsightsCommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  try {
    await dispatchInsightsSubcommand(subcommand, args);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown error occurred";
    console.error(`Error: ${message}`);
    process.exit(1);
  }
}
