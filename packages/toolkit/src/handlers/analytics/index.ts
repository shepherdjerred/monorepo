import { MAX_SQL_ROWS } from "@shepherdjerred/analytics/shared/ingest-contract.ts";
import { parseArgs } from "node:util";
import { formatJson } from "#lib/output/formatter.ts";
import {
  COMMON_OPTIONS,
  parseDashboardId,
  parseFunnelEntity,
  parseFunnelSteps,
  parseIntRange,
  parseRetentionInterval,
  parseSqlFormat,
  parseStageFlag,
  parseWindowMinutes,
  rejectUnexpectedPositionals,
  requireSinglePositional,
} from "./args.ts";
import {
  createAnalyticsClient,
  DEFAULT_ANALYTICS_URL,
  formatAnalyticsError,
} from "#lib/analytics/client.ts";
import {
  formatEventsMarkdown,
  formatFrictionMarkdown,
  formatFunnelMarkdown,
  formatRetentionMarkdown,
  formatSessionMarkdown,
  formatSqlOutput,
} from "./format-explore.ts";
import {
  formatAiReferralsMarkdown,
  formatDashboardListMarkdown,
  formatDashboardMarkdown,
  formatOverviewMarkdown,
  formatPinterestMarkdown,
  formatSchemaMarkdown,
  formatSitesMarkdown,
} from "./format-overview.ts";

const DEFAULT_SQL_LIMIT = 250;

const HELP_TEXT = `
toolkit analytics - First-party product & web analytics

Subcommands:
  schema [--site <key>] [--days 30] [--stage <stage>] [--json]
      List observed event names, counts, sources, and property keys
  overview [--days 7|30] [--stage <stage>] [--json]
      Cross-site traffic, Web Vitals, top pages, and top referrers
  dashboard list [--json]
      List built-in dashboards
  dashboard show <id> [--days 90] [--site <key>] [--stage <stage>] [--json]
      Render a built-in dashboard (website-metrics, paid-acquisition,
      scout-growth, scout-features, storm-product, streambot-usage, console-latency)
  funnel --steps <e1,e2,...> [--window 30m|24h|7d] [--site <key>] [--days 30] [--entity person|distinct_id|guild] [--json]
      Compute an ordered conversion funnel
  retention --cohort <event> [--return <event>] [--interval day|week] [--tz UTC|America/Los_Angeles] [--days 90] [--periods 6] [--site <key>] [--json]
      Compute cohort retention matrix
  friction [--site <key>] [--days 7] [--limit 50] [--stage <stage>] [--json]
      List top rageclick & dead-click UX hotspots
  session <sessionId> [--json]
      Inspect the full chronological timeline for a single session
  events [--site <key>] [--event <name>] [--guild <id>] [--distinct-id <id>] [--session <id>] [--limit 50] [--before <iso>] [--stage <stage>] [--json]
      Query recent live events
  sql "<SELECT ...>" [--format markdown|json|csv] [--limit 250] [--json]
      Execute a read-only SQL query against resolved_events / public_sites
  pinterest [--days 30] [--campaign <id>] [--json]
      First-party Pinterest-tagged traffic and observed actions
  ai-referrals [--site <key>] [--days 30] [--stage <stage>] [--limit 20] [--json]
      AI assistant referral traffic by provider, site, and landing page
  sites [--json]
      List registered analytics sites (never exposes write tokens)

Common options:
  --json                 Output structured JSON
  --url <url>            Override ANALYTICS_URL

Environment:
  ANALYTICS_URL          Default: ${DEFAULT_ANALYTICS_URL}
`;

function isHelpRequested(subcommand: string, args: readonly string[]): boolean {
  return (
    subcommand.length === 0 ||
    subcommand === "--help" ||
    subcommand === "-h" ||
    args.includes("--help") ||
    args.includes("-h")
  );
}

function printOutput<T>(
  data: T,
  json: boolean,
  formatMarkdown: (value: T) => string,
): void {
  console.log(json ? formatJson(data) : formatMarkdown(data));
}

async function runSchema(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      ...COMMON_OPTIONS,
      site: { type: "string" },
      days: { type: "string" },
      stage: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });
  rejectUnexpectedPositionals(
    positionals,
    "toolkit analytics schema [--site <key>] [--days 30] [--json]",
  );
  const client = createAnalyticsClient(values.url);
  const data = await client.schema.query({
    siteKey: values.site,
    days: parseIntRange(values.days, "--days", { min: 1, max: 365 }) ?? 30,
    stage: parseStageFlag(values.stage),
  });
  printOutput(data, values.json, formatSchemaMarkdown);
}

async function runOverview(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      ...COMMON_OPTIONS,
      days: { type: "string" },
      stage: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });
  rejectUnexpectedPositionals(
    positionals,
    "toolkit analytics overview [--days 7|30] [--json]",
  );
  const client = createAnalyticsClient(values.url);
  const data = await client.overview.query({
    days: parseIntRange(values.days, "--days", { min: 1, max: 90 }) ?? 7,
    stage: parseStageFlag(values.stage),
  });
  printOutput(data, values.json, formatOverviewMarkdown);
}

async function runDashboard(args: string[]): Promise<void> {
  const action = args[0];
  if (action === "list") {
    const { values, positionals } = parseArgs({
      args: args.slice(1),
      options: COMMON_OPTIONS,
      allowPositionals: true,
      strict: true,
    });
    rejectUnexpectedPositionals(
      positionals,
      "toolkit analytics dashboard list [--json]",
    );
    const client = createAnalyticsClient(values.url);
    const data = await client.dashboardList.query();
    printOutput(data, values.json, formatDashboardListMarkdown);
    return;
  }

  if (action === "show") {
    const { values, positionals } = parseArgs({
      args: args.slice(1),
      options: {
        ...COMMON_OPTIONS,
        days: { type: "string" },
        site: { type: "string" },
        stage: { type: "string" },
      },
      allowPositionals: true,
      strict: true,
    });
    const rawId = requireSinglePositional(
      positionals,
      "Dashboard ID",
      "toolkit analytics dashboard show <id> [--days 90] [--site <key>] [--json]",
    );
    const id = parseDashboardId(rawId);
    const days = parseIntRange(values.days, "--days", { min: 1, max: 365 });
    const client = createAnalyticsClient(values.url);
    const data = await client.dashboard.query({
      id,
      ...(days === undefined ? {} : { days }),
      siteKey: values.site,
      stage: parseStageFlag(values.stage),
    });
    printOutput(data, values.json, formatDashboardMarkdown);
    return;
  }

  throw new Error(
    `Unknown dashboard action: ${action ?? "(missing)"}. Usage: toolkit analytics dashboard list | show <id>`,
  );
}

async function runFunnel(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      ...COMMON_OPTIONS,
      steps: { type: "string" },
      window: { type: "string" },
      site: { type: "string" },
      days: { type: "string" },
      stage: { type: "string" },
      entity: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });
  rejectUnexpectedPositionals(
    positionals,
    "toolkit analytics funnel --steps <e1,e2,...> [--window 30m|24h|7d] [--site <key>] [--days 30] [--json]",
  );
  const steps = parseFunnelSteps(values.steps);
  const windowMinutes = parseWindowMinutes(values.window);
  const client = createAnalyticsClient(values.url);
  const data = await client.funnel.query({
    steps: steps.map((event) => ({ event, filters: [] })),
    ...(windowMinutes === undefined ? {} : { windowMinutes }),
    siteKey: values.site,
    days: parseIntRange(values.days, "--days", { min: 1, max: 365 }) ?? 30,
    stage: parseStageFlag(values.stage),
    entityKey: parseFunnelEntity(values.entity),
    filters: [],
  });
  printOutput(data, values.json, formatFunnelMarkdown);
}

async function runRetention(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      ...COMMON_OPTIONS,
      cohort: { type: "string" },
      return: { type: "string" },
      interval: { type: "string" },
      tz: { type: "string" },
      days: { type: "string" },
      periods: { type: "string" },
      site: { type: "string" },
      stage: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });
  rejectUnexpectedPositionals(
    positionals,
    "toolkit analytics retention --cohort <event> [--return <event>] [--interval day|week] [--tz UTC] [--days 90] [--json]",
  );
  const cohortEvent = values.cohort?.trim();
  if (cohortEvent === undefined || cohortEvent.length === 0) {
    throw new Error(
      "--cohort is required. Usage: toolkit analytics retention --cohort <event> [--return <event>]",
    );
  }
  const returnEvent = values.return?.trim();
  const client = createAnalyticsClient(values.url);
  const data = await client.retention.query({
    cohortEvent,
    returnEvent:
      returnEvent !== undefined && returnEvent.length > 0 ? returnEvent : null,
    period: parseRetentionInterval(values.interval),
    periods:
      parseIntRange(values.periods, "--periods", { min: 1, max: 12 }) ?? 6,
    timezone: values.tz ?? "UTC",
    days: parseIntRange(values.days, "--days", { min: 1, max: 365 }) ?? 90,
    siteKey: values.site,
    stage: parseStageFlag(values.stage),
    firstSeenOnly: false,
    excludeIncompleteFollowingPeriod: false,
    filters: [],
  });
  printOutput(data, values.json, formatRetentionMarkdown);
}

async function runFriction(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      ...COMMON_OPTIONS,
      site: { type: "string" },
      days: { type: "string" },
      limit: { type: "string" },
      stage: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });
  rejectUnexpectedPositionals(
    positionals,
    "toolkit analytics friction [--site <key>] [--days 7] [--json]",
  );
  const client = createAnalyticsClient(values.url);
  const data = await client.friction.query({
    siteKey: values.site,
    days: parseIntRange(values.days, "--days", { min: 1, max: 90 }) ?? 7,
    limit: parseIntRange(values.limit, "--limit", { min: 1, max: 200 }) ?? 50,
    stage: parseStageFlag(values.stage),
  });
  printOutput(data, values.json, formatFrictionMarkdown);
}

async function runSession(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: COMMON_OPTIONS,
    allowPositionals: true,
    strict: true,
  });
  const sessionId = requireSinglePositional(
    positionals,
    "Session ID",
    "toolkit analytics session <sessionId> [--json]",
  );
  const client = createAnalyticsClient(values.url);
  const data = await client.sessionTimeline.query({ sessionId });
  if (data === null) {
    throw new Error(`Session not found: ${sessionId}`);
  }
  printOutput(data, values.json, formatSessionMarkdown);
}

async function runEvents(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      ...COMMON_OPTIONS,
      site: { type: "string" },
      event: { type: "string" },
      guild: { type: "string" },
      "distinct-id": { type: "string" },
      session: { type: "string" },
      before: { type: "string" },
      limit: { type: "string" },
      stage: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });
  rejectUnexpectedPositionals(
    positionals,
    "toolkit analytics events [--site <key>] [--event <name>] [--guild <id>] [--distinct-id <id>] [--limit 50] [--json]",
  );
  const client = createAnalyticsClient(values.url);
  const data = await client.liveEvents.query({
    siteKey: values.site,
    event: values.event,
    guildId: values.guild,
    distinctId: values["distinct-id"],
    sessionId: values.session,
    before: values.before,
    limit: parseIntRange(values.limit, "--limit", { min: 1, max: 200 }) ?? 50,
    stage: parseStageFlag(values.stage),
  });
  printOutput(data, values.json, formatEventsMarkdown);
}

async function runSql(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      ...COMMON_OPTIONS,
      format: { type: "string" },
      limit: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });
  const query = requireSinglePositional(
    positionals,
    "SQL query",
    'toolkit analytics sql "<SELECT ...>" [--format markdown|json|csv] [--limit 250]',
  );
  const format = parseSqlFormat(values.format, values.json);
  const limit =
    parseIntRange(values.limit, "--limit", { min: 1, max: MAX_SQL_ROWS }) ??
    DEFAULT_SQL_LIMIT;
  const client = createAnalyticsClient(values.url);
  const data = await client.sql.mutate({ query, limit });
  console.log(formatSqlOutput(data, format));
}

async function runPinterest(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      ...COMMON_OPTIONS,
      days: { type: "string" },
      campaign: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });
  rejectUnexpectedPositionals(
    positionals,
    "toolkit analytics pinterest [--days 30] [--json]",
  );
  const client = createAnalyticsClient(values.url);
  const data = await client.pinterestAttribution.query({
    days: parseIntRange(values.days, "--days", { min: 1, max: 365 }) ?? 30,
    campaignId: values.campaign,
  });
  printOutput(data, values.json, (result) =>
    formatPinterestMarkdown(result, values.campaign),
  );
}

async function runAiReferrals(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      ...COMMON_OPTIONS,
      site: { type: "string" },
      days: { type: "string" },
      stage: { type: "string" },
      limit: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });
  rejectUnexpectedPositionals(
    positionals,
    "toolkit analytics ai-referrals [--site <key>] [--days 30] [--stage <stage>] [--limit 20] [--json]",
  );
  const client = createAnalyticsClient(values.url);
  const data = await client.aiReferrals.query({
    siteKey: values.site,
    days: parseIntRange(values.days, "--days", { min: 1, max: 365 }) ?? 30,
    stage: parseStageFlag(values.stage),
    limit: parseIntRange(values.limit, "--limit", { min: 1, max: 100 }) ?? 20,
  });
  printOutput(data, values.json, formatAiReferralsMarkdown);
}

async function runSites(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: COMMON_OPTIONS,
    allowPositionals: true,
    strict: true,
  });
  rejectUnexpectedPositionals(positionals, "toolkit analytics sites [--json]");
  const client = createAnalyticsClient(values.url);
  const data = await client.sites.query();
  printOutput(data, values.json, formatSitesMarkdown);
}

const RUNNERS = new Map<string, (args: string[]) => Promise<void>>([
  ["schema", runSchema],
  ["overview", runOverview],
  ["dashboard", runDashboard],
  ["funnel", runFunnel],
  ["retention", runRetention],
  ["friction", runFriction],
  ["session", runSession],
  ["events", runEvents],
  ["sql", runSql],
  ["pinterest", runPinterest],
  ["ai-referrals", runAiReferrals],
  ["sites", runSites],
]);

export async function dispatchAnalyticsSubcommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  if (subcommand === undefined || isHelpRequested(subcommand, args)) {
    console.log(HELP_TEXT.trim());
    return;
  }
  const runner = RUNNERS.get(subcommand);
  if (runner === undefined) {
    throw new Error(`Unknown analytics subcommand: ${subcommand}`);
  }
  await runner(args);
}

export async function handleAnalyticsCommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  try {
    await dispatchAnalyticsSubcommand(subcommand, args);
  } catch (error) {
    console.error(`Error: ${formatAnalyticsError(error)}`);
    process.exit(1);
  }
}
