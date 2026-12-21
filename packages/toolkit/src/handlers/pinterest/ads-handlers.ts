import { parseArgs } from "node:util";
import { dollarsToMicros } from "@shepherdjerred/ops-clients/pinterest/budget.ts";
import type { PinterestJsonObject } from "@shepherdjerred/ops-clients/pinterest/schemas.ts";
import { parseJsonArrayOrObjectInput } from "#commands/pinterest/client.ts";
import {
  pinterestAdGroupsListCommand,
  pinterestAdsListCommand,
  pinterestCampaignsListCommand,
} from "#commands/pinterest/read.ts";
import {
  pinterestAdGroupsMutateCommand,
  pinterestAdsMutateCommand,
  pinterestCampaignsMutateCommand,
} from "#commands/pinterest/write.ts";
import { parseDollarFlag, parseStatuses, splitCsv } from "./parse.ts";

export const PINTEREST_COMMON_OPTS = {
  account: { type: "string" },
  sandbox: { type: "boolean", default: false },
  json: { type: "boolean", default: false },
  "dry-run": { type: "boolean", default: false },
  "max-daily-budget": { type: "string" },
  file: { type: "string" },
  "input-json": { type: "string" },
} as const;

type CrudAction = "list" | "create" | "update" | "pause" | "enable";

function extractCrudAction(args: string[]): {
  readonly action: CrudAction;
  readonly rest: string[];
} {
  const first = args[0];
  if (
    first === "create" ||
    first === "update" ||
    first === "pause" ||
    first === "enable" ||
    first === "list"
  ) {
    return { action: first, rest: args.slice(1) };
  }
  return { action: "list", rest: args };
}

function buildWriteBaseOptions(values: {
  readonly account?: string | undefined;
  readonly sandbox: boolean;
  readonly json: boolean;
  readonly "dry-run": boolean;
  readonly "max-daily-budget"?: string | undefined;
}): {
  readonly accountId: string | undefined;
  readonly sandbox: boolean;
  readonly json: boolean;
  readonly dryRun: boolean;
  readonly maxDailyBudgetDollars: number | undefined;
} {
  return {
    accountId: values.account,
    sandbox: values.sandbox,
    json: values.json,
    dryRun: values["dry-run"],
    maxDailyBudgetDollars: parseDollarFlag(
      values["max-daily-budget"],
      "--max-daily-budget",
    ),
  };
}

function buildStatusTogglePayloads(
  resource: string,
  action: "pause" | "enable",
  positionals: readonly string[],
): PinterestJsonObject[] {
  if (positionals.length === 0) {
    throw new Error(`Usage: toolkit pinterest ${resource} ${action} <id...>`);
  }
  const status = action === "pause" ? "PAUSED" : "ACTIVE";
  return positionals.map((id) => ({ id, status }));
}

function buildCampaignUpdatePayload(
  positionals: readonly string[],
  values: {
    readonly name?: string | undefined;
    readonly status?: string | undefined;
    readonly "daily-budget"?: string | undefined;
  },
): PinterestJsonObject[] {
  const id = positionals[0];
  if (id === undefined) {
    throw new Error(
      "Usage: toolkit pinterest campaigns update <id> [--name ...] [--status ...] [--daily-budget <$>] | --file <json>",
    );
  }
  const daily = parseDollarFlag(values["daily-budget"], "--daily-budget");
  return [
    {
      id,
      ...(values.name === undefined ? {} : { name: values.name }),
      ...(values.status === undefined
        ? {}
        : { status: values.status.toUpperCase() }),
      ...(daily === undefined
        ? {}
        : { daily_spend_cap: dollarsToMicros(daily) }),
    },
  ];
}

export async function handleCampaigns(args: string[]): Promise<void> {
  const { action, rest } = extractCrudAction(args);
  const { values, positionals } = parseArgs({
    args: rest,
    options: {
      ...PINTEREST_COMMON_OPTS,
      status: { type: "string" },
      ids: { type: "string" },
      name: { type: "string" },
      "daily-budget": { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });
  const base = buildWriteBaseOptions(values);

  if (action === "list") {
    await pinterestCampaignsListCommand({
      ...base,
      statuses: parseStatuses(values.status),
      campaignIds: splitCsv(values.ids),
    });
    return;
  }
  if (action === "pause" || action === "enable") {
    await pinterestCampaignsMutateCommand({
      ...base,
      action: "update",
      payloads: buildStatusTogglePayloads("campaigns", action, positionals),
    });
    return;
  }
  if (action === "create") {
    const payloads = await parseJsonArrayOrObjectInput(
      values.file,
      values["input-json"],
    );
    await pinterestCampaignsMutateCommand({
      ...base,
      action: "create",
      payloads,
    });
    return;
  }
  const hasJson =
    values.file !== undefined || values["input-json"] !== undefined;
  const payloads = hasJson
    ? await parseJsonArrayOrObjectInput(values.file, values["input-json"])
    : buildCampaignUpdatePayload(positionals, values);
  await pinterestCampaignsMutateCommand({
    ...base,
    action: "update",
    payloads,
  });
}

function buildAdGroupUpdatePayload(
  positionals: readonly string[],
  values: {
    readonly name?: string | undefined;
    readonly status?: string | undefined;
    readonly "daily-budget"?: string | undefined;
    readonly bid?: string | undefined;
  },
): PinterestJsonObject[] {
  const id = positionals[0];
  if (id === undefined) {
    throw new Error(
      "Usage: toolkit pinterest ad-groups update <id> [--status ...] [--daily-budget <$>] [--bid <$>] | --file <json>",
    );
  }
  const daily = parseDollarFlag(values["daily-budget"], "--daily-budget");
  const bid = parseDollarFlag(values.bid, "--bid");
  return [
    {
      id,
      ...(values.name === undefined ? {} : { name: values.name }),
      ...(values.status === undefined
        ? {}
        : { status: values.status.toUpperCase() }),
      ...(daily === undefined
        ? {}
        : {
            budget_type: "DAILY",
            budget_in_micro_currency: dollarsToMicros(daily),
          }),
      ...(bid === undefined
        ? {}
        : { bid_in_micro_currency: dollarsToMicros(bid) }),
    },
  ];
}

export async function handleAdGroups(args: string[]): Promise<void> {
  const { action, rest } = extractCrudAction(args);
  const { values, positionals } = parseArgs({
    args: rest,
    options: {
      ...PINTEREST_COMMON_OPTS,
      campaign: { type: "string" },
      status: { type: "string" },
      targeting: { type: "boolean", default: false },
      name: { type: "string" },
      "daily-budget": { type: "string" },
      bid: { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });
  const base = buildWriteBaseOptions(values);

  if (action === "list") {
    await pinterestAdGroupsListCommand({
      ...base,
      statuses: parseStatuses(values.status),
      campaignIds: splitCsv(values.campaign),
      includeTargeting: values.targeting,
    });
    return;
  }
  if (action === "pause" || action === "enable") {
    await pinterestAdGroupsMutateCommand({
      ...base,
      action: "update",
      payloads: buildStatusTogglePayloads("ad-groups", action, positionals),
    });
    return;
  }
  if (action === "create") {
    const payloads = await parseJsonArrayOrObjectInput(
      values.file,
      values["input-json"],
    );
    await pinterestAdGroupsMutateCommand({
      ...base,
      action: "create",
      payloads,
    });
    return;
  }
  const hasJson =
    values.file !== undefined || values["input-json"] !== undefined;
  const payloads = hasJson
    ? await parseJsonArrayOrObjectInput(values.file, values["input-json"])
    : buildAdGroupUpdatePayload(positionals, values);
  await pinterestAdGroupsMutateCommand({ ...base, action: "update", payloads });
}

function buildAdCreatePayload(values: {
  readonly "ad-group"?: string | undefined;
  readonly pin?: string | undefined;
  readonly "creative-type"?: string | undefined;
  readonly status?: string | undefined;
  readonly name?: string | undefined;
  readonly url?: string | undefined;
}): PinterestJsonObject[] {
  if (values["ad-group"] === undefined || values.pin === undefined) {
    throw new Error(
      "Usage: toolkit pinterest ads create --ad-group <id> --pin <pinId> [--name ...] [--url ...] | --file <json>",
    );
  }
  return [
    {
      ad_group_id: values["ad-group"],
      pin_id: values.pin,
      creative_type: values["creative-type"] ?? "REGULAR",
      status: values.status?.toUpperCase() ?? "PAUSED",
      ...(values.name === undefined ? {} : { name: values.name }),
      ...(values.url === undefined ? {} : { destination_url: values.url }),
    },
  ];
}

function buildAdUpdatePayload(
  positionals: readonly string[],
  values: {
    readonly name?: string | undefined;
    readonly status?: string | undefined;
    readonly url?: string | undefined;
  },
): PinterestJsonObject[] {
  const id = positionals[0];
  if (id === undefined) {
    throw new Error(
      "Usage: toolkit pinterest ads update <id> [--status ...] [--name ...] [--url ...] | --file <json>",
    );
  }
  return [
    {
      id,
      ...(values.name === undefined ? {} : { name: values.name }),
      ...(values.status === undefined
        ? {}
        : { status: values.status.toUpperCase() }),
      ...(values.url === undefined ? {} : { destination_url: values.url }),
    },
  ];
}

export async function handleAds(args: string[]): Promise<void> {
  const { action, rest } = extractCrudAction(args);
  const { values, positionals } = parseArgs({
    args: rest,
    options: {
      ...PINTEREST_COMMON_OPTS,
      campaign: { type: "string" },
      "ad-group": { type: "string" },
      status: { type: "string" },
      "with-pins": { type: "boolean", default: false },
      pin: { type: "string" },
      name: { type: "string" },
      url: { type: "string" },
      "creative-type": { type: "string" },
    },
    allowPositionals: true,
    strict: true,
  });
  const base = {
    accountId: values.account,
    sandbox: values.sandbox,
    json: values.json,
    dryRun: values["dry-run"],
  };

  if (action === "list") {
    await pinterestAdsListCommand({
      ...base,
      statuses: parseStatuses(values.status),
      campaignIds: splitCsv(values.campaign),
      adGroupIds: splitCsv(values["ad-group"]),
      withPins: values["with-pins"],
    });
    return;
  }
  if (action === "pause" || action === "enable") {
    await pinterestAdsMutateCommand({
      ...base,
      action: "update",
      payloads: buildStatusTogglePayloads("ads", action, positionals),
    });
    return;
  }
  const hasJson =
    values.file !== undefined || values["input-json"] !== undefined;
  if (action === "create") {
    const payloads = hasJson
      ? await parseJsonArrayOrObjectInput(values.file, values["input-json"])
      : buildAdCreatePayload(values);
    await pinterestAdsMutateCommand({ ...base, action: "create", payloads });
    return;
  }
  const payloads = hasJson
    ? await parseJsonArrayOrObjectInput(values.file, values["input-json"])
    : buildAdUpdatePayload(positionals, values);
  await pinterestAdsMutateCommand({ ...base, action: "update", payloads });
}
