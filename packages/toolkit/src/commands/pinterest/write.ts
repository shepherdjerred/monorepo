import { formatJson } from "#lib/output/formatter.ts";
import {
  DEFAULT_MAX_DAILY_BUDGET_MICROS,
  dollarsToMicros,
  simulateAdGroupBudgetChange,
  simulateCampaignBudgetChange,
  type AdGroupBudgetPatch,
  type BudgetSimulationResult,
  type CampaignBudgetPatch,
} from "@shepherdjerred/ops-clients/pinterest/budget.ts";
import type { PinterestJsonObject } from "@shepherdjerred/ops-clients/pinterest/schemas.ts";
import {
  getPinterestClient,
  resolveAccountId,
  type PinterestBaseOptions,
} from "./client.ts";
import { formatBudgetSimulationMarkdown } from "./format.ts";

export type PinterestWriteOptions = PinterestBaseOptions & {
  readonly dryRun?: boolean | undefined;
  readonly maxDailyBudgetDollars?: number | undefined;
};

function readOptionalString(
  obj: PinterestJsonObject,
  key: string,
): string | undefined {
  const value = obj[key];
  return typeof value === "string" ? value : undefined;
}

function readOptionalNullableNumber(
  obj: PinterestJsonObject,
  key: string,
): number | null | undefined {
  const value = obj[key];
  if (value === null) return null;
  return typeof value === "number" ? value : undefined;
}

function toCampaignBudgetPatch(obj: PinterestJsonObject): CampaignBudgetPatch {
  return {
    id: readOptionalString(obj, "id"),
    name: readOptionalString(obj, "name"),
    status: readOptionalString(obj, "status"),
    daily_spend_cap: readOptionalNullableNumber(obj, "daily_spend_cap"),
    lifetime_spend_cap: readOptionalNullableNumber(obj, "lifetime_spend_cap"),
  };
}

function toAdGroupBudgetPatch(obj: PinterestJsonObject): AdGroupBudgetPatch {
  return {
    id: readOptionalString(obj, "id"),
    campaign_id: readOptionalString(obj, "campaign_id"),
    name: readOptionalString(obj, "name"),
    status: readOptionalString(obj, "status"),
    budget_type: readOptionalString(obj, "budget_type"),
    budget_in_micro_currency: readOptionalNullableNumber(
      obj,
      "budget_in_micro_currency",
    ),
  };
}

export function outputMutation(input: {
  readonly title: string;
  readonly json: boolean;
  readonly dryRun: boolean;
  readonly payload: unknown;
  readonly result?: unknown;
  readonly budgetSimulation?: BudgetSimulationResult | undefined;
}): void {
  if (input.json) {
    console.log(
      formatJson({
        dryRun: input.dryRun,
        payload: input.payload,
        ...(input.budgetSimulation === undefined
          ? {}
          : { budget: input.budgetSimulation }),
        ...(input.result === undefined ? {} : { result: input.result }),
      }),
    );
    return;
  }
  const lines = [`## ${input.dryRun ? "[DRY RUN] " : ""}${input.title}`, ""];
  if (input.budgetSimulation !== undefined) {
    lines.push(formatBudgetSimulationMarkdown(input.budgetSimulation), "");
  }
  lines.push(
    "```json",
    JSON.stringify(input.dryRun ? input.payload : input.result, null, 2),
    "```",
  );
  console.log(lines.join("\n"));
}

export async function checkBudgetGuard(input: {
  readonly kind: "campaign" | "ad_group";
  readonly accountId: string;
  readonly payloads: readonly PinterestJsonObject[];
  readonly options: PinterestWriteOptions;
}): Promise<BudgetSimulationResult> {
  const client = await getPinterestClient({
    ...input.options,
    requireRefreshToken: true,
  });
  const [campaigns, adGroups] = await Promise.all([
    client.listCampaigns(input.accountId),
    client.listAdGroups(input.accountId),
  ]);
  const limitMicros =
    input.options.maxDailyBudgetDollars === undefined
      ? DEFAULT_MAX_DAILY_BUDGET_MICROS
      : dollarsToMicros(input.options.maxDailyBudgetDollars);
  const simulation =
    input.kind === "campaign"
      ? simulateCampaignBudgetChange({
          campaigns,
          adGroups,
          patches: input.payloads.map((p) => toCampaignBudgetPatch(p)),
          limitMicros,
        })
      : simulateAdGroupBudgetChange({
          campaigns,
          adGroups,
          patches: input.payloads.map((p) => toAdGroupBudgetPatch(p)),
          limitMicros,
        });

  if (!simulation.allowed && input.options.dryRun !== true) {
    throw new Error(
      `${simulation.reason ?? "Daily budget guardrail exceeded."} Pass --dry-run to inspect or lower active caps first.`,
    );
  }
  return simulation;
}

export async function pinterestCampaignsMutateCommand(
  options: PinterestWriteOptions & {
    readonly action: "create" | "update";
    readonly payloads: readonly PinterestJsonObject[];
  },
): Promise<void> {
  const accountId = resolveAccountId(options.accountId);
  const simulation = await checkBudgetGuard({
    kind: "campaign",
    accountId,
    payloads: options.payloads,
    options,
  });
  if (options.dryRun === true) {
    outputMutation({
      title: `Pinterest Campaigns ${options.action}`,
      json: options.json === true,
      dryRun: true,
      payload: options.payloads,
      budgetSimulation: simulation,
    });
    return;
  }
  const client = await getPinterestClient({
    ...options,
    requireRefreshToken: true,
  });
  const result =
    options.action === "create"
      ? await client.createCampaigns(accountId, options.payloads)
      : await client.updateCampaigns(accountId, options.payloads);
  outputMutation({
    title: `Pinterest Campaigns ${options.action}`,
    json: options.json === true,
    dryRun: false,
    payload: options.payloads,
    result,
    budgetSimulation: simulation,
  });
}

export async function pinterestAdGroupsMutateCommand(
  options: PinterestWriteOptions & {
    readonly action: "create" | "update";
    readonly payloads: readonly PinterestJsonObject[];
  },
): Promise<void> {
  const accountId = resolveAccountId(options.accountId);
  const simulation = await checkBudgetGuard({
    kind: "ad_group",
    accountId,
    payloads: options.payloads,
    options,
  });
  if (options.dryRun === true) {
    outputMutation({
      title: `Pinterest Ad Groups ${options.action}`,
      json: options.json === true,
      dryRun: true,
      payload: options.payloads,
      budgetSimulation: simulation,
    });
    return;
  }
  const client = await getPinterestClient({
    ...options,
    requireRefreshToken: true,
  });
  const result =
    options.action === "create"
      ? await client.createAdGroups(accountId, options.payloads)
      : await client.updateAdGroups(accountId, options.payloads);
  outputMutation({
    title: `Pinterest Ad Groups ${options.action}`,
    json: options.json === true,
    dryRun: false,
    payload: options.payloads,
    result,
    budgetSimulation: simulation,
  });
}

export async function pinterestAdsMutateCommand(
  options: PinterestWriteOptions & {
    readonly action: "create" | "update";
    readonly payloads: readonly PinterestJsonObject[];
  },
): Promise<void> {
  const accountId = resolveAccountId(options.accountId);
  if (options.dryRun === true) {
    outputMutation({
      title: `Pinterest Ads ${options.action}`,
      json: options.json === true,
      dryRun: true,
      payload: options.payloads,
    });
    return;
  }
  const client = await getPinterestClient({
    ...options,
    requireRefreshToken: true,
  });
  const result =
    options.action === "create"
      ? await client.createAds(accountId, options.payloads)
      : await client.updateAds(accountId, options.payloads);
  outputMutation({
    title: `Pinterest Ads ${options.action}`,
    json: options.json === true,
    dryRun: false,
    payload: options.payloads,
    result,
  });
}
