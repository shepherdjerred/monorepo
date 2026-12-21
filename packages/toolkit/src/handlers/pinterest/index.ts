import { parseArgs } from "node:util";
import { pinterestAuthCommand } from "#commands/pinterest/auth.ts";
import {
  parseJsonObjectInput,
  sanitizePinterestError,
} from "#commands/pinterest/client.ts";
import {
  pinterestAccountsCommand,
  pinterestAnalyticsCommand,
  pinterestBudgetCommand,
  pinterestOverviewCommand,
  pinterestTagsCommand,
  pinterestTargetingCommand,
} from "#commands/pinterest/read.ts";
import { pinterestApiCommand } from "#commands/pinterest/write-assets.ts";
import {
  PINTEREST_COMMON_OPTS,
  handleAdGroups,
  handleAds,
  handleCampaigns,
} from "./ads-handlers.ts";
import {
  handleAudiences,
  handleBoards,
  handleKeywords,
  handlePin,
} from "./asset-handlers.ts";
import {
  isHelpRequested,
  parseAnalyticsLevel,
  parseDollarFlag,
  parseGranularity,
  parsePortFlag,
  parseTargetingTypes,
  splitCsv,
} from "./parse.ts";

const HELP_TEXT = `
toolkit pinterest - Pinterest Ads API v5 (full read/write, $10/day active budget guard)

Account & Auth:
  auth [--port 8787] [--scopes ...] [--save-op] [--no-open]
  accounts                                  List accessible ad accounts
  overview [--since 30d]                    Account snapshot: spend, budget cap, campaigns, tags, rejected ads
  budget [--max-daily-budget 10]            Show active daily budget exposure vs $10/day limit

Campaigns:
  campaigns [list] [--status ACTIVE,PAUSED] [--ids id1,id2]
  campaigns create --file <json> | --input-json <json> [--dry-run]
  campaigns update <id> [--name ...] [--status ...] [--daily-budget <$>] [--file <json>] [--dry-run]
  campaigns pause <id...> [--dry-run]
  campaigns enable <id...> [--dry-run]

Ad Groups:
  ad-groups [list] [--campaign <id>] [--status ...] [--targeting]
  ad-groups create --file <json> | --input-json <json> [--dry-run]
  ad-groups update <id> [--status ...] [--daily-budget <$>] [--bid <$>] [--file <json>] [--dry-run]
  ad-groups pause <id...> [--dry-run]
  ad-groups enable <id...> [--dry-run]

Ads:
  ads [list] [--campaign <id>] [--ad-group <id>] [--status ...] [--with-pins]
  ads create --file <json> | --ad-group <id> --pin <pinId> [--name ...] [--url ...] [--dry-run]
  ads update <id> [--status ...] [--name ...] [--url ...] [--file <json>] [--dry-run]
  ads pause <id...> [--dry-run]
  ads enable <id...> [--dry-run]

Pins & Boards:
  pin get <pinId>
  pin create --board <id> (--image <file.png|jpg> | --image-url <url>) [--title ...] [--description ...] [--alt-text ...] [--link ...] [--dry-run]
  pin update <pinId> --file <json> | --input-json <json> [--dry-run]
  pin delete <pinId> [--dry-run]
  boards [list] | boards pins <boardId> | boards create --name <name> [--description ...] [--privacy PUBLIC|SECRET] [--dry-run] | boards update <boardId> --file <json> [--dry-run]

Analytics & Assets:
  analytics [--level account|campaign|ad-group|ad] [--ids ...] [--since 30d|--start YYYY-MM-DD --end YYYY-MM-DD] [--granularity DAY|TOTAL|WEEK|MONTH]
  targeting --by <AGE_BUCKET,GENDER,GEO,INTEREST,KEYWORD,PLACEMENT,APPTYPE,LOCALE> [--level account|campaign|ad-group|ad] [--ids ...] [--since 30d]
  audiences [list] | audiences create --file <json> [--dry-run] | audiences update <id> --file <json> [--dry-run]
  tags                                      List conversion tags & recent page_visit events
  keywords --parent <campaign|adGroupId> | keywords create --file <json> [--dry-run] | keywords update --file <json> [--dry-run]
  api <GET|POST|PATCH|DELETE> <v5-path> [--file <json>|--input-json <json>] [--dry-run]

Common options:
  --account <id>                            Ad account ID (default: 549768245877)
  --sandbox                                 Target api-sandbox.pinterest.com/v5
  --max-daily-budget <dollars>              Budget guard ceiling for writes (default: 10)
  --dry-run                                 Validate payload & budget projection without mutating
  --json                                    Output structured JSON
`;

async function handleAuth(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      port: { type: "string" },
      scopes: { type: "string" },
      sandbox: { type: "boolean", default: false },
      "save-op": { type: "boolean", default: false },
      "no-open": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
    allowPositionals: false,
    strict: true,
  });
  await pinterestAuthCommand({
    port: parsePortFlag(values.port),
    scopes: splitCsv(values.scopes),
    sandbox: values.sandbox,
    saveOp: values["save-op"],
    openBrowser: !values["no-open"],
    json: values.json,
  });
}

async function handleApi(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: PINTEREST_COMMON_OPTS,
    allowPositionals: true,
    strict: true,
  });
  const rawMethod = positionals[0]?.toUpperCase();
  const apiPath = positionals[1];
  if (
    apiPath === undefined ||
    (rawMethod !== "GET" &&
      rawMethod !== "POST" &&
      rawMethod !== "PATCH" &&
      rawMethod !== "DELETE")
  ) {
    throw new Error(
      "Usage: toolkit pinterest api <GET|POST|PATCH|DELETE> <v5-path> [--file <json>|--input-json <json>]",
    );
  }
  const hasBody =
    values.file !== undefined || values["input-json"] !== undefined;
  const body = hasBody
    ? await parseJsonObjectInput(values.file, values["input-json"])
    : undefined;
  await pinterestApiCommand({
    accountId: values.account,
    sandbox: values.sandbox,
    json: true,
    dryRun: values["dry-run"],
    method: rawMethod,
    apiPath,
    body,
  });
}

async function handleAnalytics(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      ...PINTEREST_COMMON_OPTS,
      level: { type: "string" },
      ids: { type: "string" },
      since: { type: "string" },
      start: { type: "string" },
      end: { type: "string" },
      granularity: { type: "string" },
      columns: { type: "string" },
    },
    allowPositionals: false,
    strict: true,
  });
  await pinterestAnalyticsCommand({
    accountId: values.account,
    sandbox: values.sandbox,
    json: values.json,
    level: parseAnalyticsLevel(values.level),
    ids: splitCsv(values.ids),
    since: values.since,
    start: values.start,
    end: values.end,
    granularity: parseGranularity(values.granularity),
    columns: splitCsv(values.columns),
  });
}

async function handleTargeting(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      ...PINTEREST_COMMON_OPTS,
      level: { type: "string" },
      by: { type: "string" },
      ids: { type: "string" },
      since: { type: "string" },
      start: { type: "string" },
      end: { type: "string" },
      granularity: { type: "string" },
    },
    allowPositionals: false,
    strict: true,
  });
  await pinterestTargetingCommand({
    accountId: values.account,
    sandbox: values.sandbox,
    json: values.json,
    level: parseAnalyticsLevel(values.level),
    targetingTypes: parseTargetingTypes(values.by),
    ids: splitCsv(values.ids),
    since: values.since,
    start: values.start,
    end: values.end,
    granularity: parseGranularity(values.granularity),
  });
}

export async function dispatchPinterestSubcommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  if (subcommand === undefined || isHelpRequested(subcommand, args)) {
    console.log(HELP_TEXT.trim());
    return;
  }

  switch (subcommand) {
    case "auth":
      await handleAuth(args);
      return;
    case "accounts": {
      const { values } = parseArgs({
        args,
        options: PINTEREST_COMMON_OPTS,
        allowPositionals: false,
        strict: true,
      });
      await pinterestAccountsCommand({
        sandbox: values.sandbox,
        json: values.json,
      });
      return;
    }
    case "budget": {
      const { values } = parseArgs({
        args,
        options: PINTEREST_COMMON_OPTS,
        allowPositionals: false,
        strict: true,
      });
      await pinterestBudgetCommand({
        accountId: values.account,
        sandbox: values.sandbox,
        json: values.json,
        maxDailyBudgetDollars: parseDollarFlag(
          values["max-daily-budget"],
          "--max-daily-budget",
        ),
      });
      return;
    }
    case "overview": {
      const { values } = parseArgs({
        args,
        options: {
          ...PINTEREST_COMMON_OPTS,
          since: { type: "string" },
          start: { type: "string" },
          end: { type: "string" },
        },
        allowPositionals: false,
        strict: true,
      });
      await pinterestOverviewCommand({
        accountId: values.account,
        sandbox: values.sandbox,
        json: values.json,
        since: values.since,
        start: values.start,
        end: values.end,
      });
      return;
    }
    case "campaigns":
      await handleCampaigns(args);
      return;
    case "ad-groups":
      await handleAdGroups(args);
      return;
    case "ads":
      await handleAds(args);
      return;
    case "pin":
      await handlePin(args);
      return;
    case "boards":
      await handleBoards(args);
      return;
    case "analytics":
      await handleAnalytics(args);
      return;
    case "targeting":
      await handleTargeting(args);
      return;
    case "audiences":
      await handleAudiences(args);
      return;
    case "tags": {
      const { values } = parseArgs({
        args,
        options: PINTEREST_COMMON_OPTS,
        allowPositionals: false,
        strict: true,
      });
      await pinterestTagsCommand({
        accountId: values.account,
        sandbox: values.sandbox,
        json: values.json,
      });
      return;
    }
    case "keywords":
      await handleKeywords(args);
      return;
    case "api":
      await handleApi(args);
      return;
    default:
      throw new Error(`Unknown pinterest subcommand: ${subcommand}`);
  }
}

export async function handlePinterestCommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  try {
    await dispatchPinterestSubcommand(subcommand, args);
  } catch (error) {
    console.error(`Error: ${sanitizePinterestError(error)}`);
    process.exit(1);
  }
}
