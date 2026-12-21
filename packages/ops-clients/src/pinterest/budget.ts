import type { PinterestAdGroup, PinterestCampaign } from "./schemas.ts";

export const DEFAULT_MAX_DAILY_BUDGET_MICROS = 10_000_000;
const MICROS_PER_DOLLAR = 1_000_000;

export function dollarsToMicros(dollars: number): number {
  if (!Number.isFinite(dollars) || dollars < 0) {
    throw new Error(`Invalid dollar amount: ${String(dollars)}`);
  }
  return Math.round(dollars * MICROS_PER_DOLLAR);
}

export function microsToDollars(micros: number): number {
  return micros / MICROS_PER_DOLLAR;
}

export function formatMicrosUsd(micros: number | null | undefined): string {
  if (micros === null || micros === undefined || !Number.isFinite(micros)) {
    return "—";
  }
  return `$${microsToDollars(micros).toFixed(2)}`;
}

export type CampaignDailyBudgetBreakdown = {
  readonly campaignId: string;
  readonly campaignName: string;
  readonly status: string;
  readonly effectiveDailyMicros: number;
  readonly source: "campaign_cap" | "ad_groups" | "uncapped" | "inactive";
  readonly uncappedAdGroupIds: readonly string[];
};

export type AccountDailyBudgetSummary = {
  readonly activeDailyMicros: number;
  readonly limitMicros: number;
  readonly remainingMicros: number;
  readonly exceeded: boolean;
  readonly uncappedActiveIds: readonly string[];
  readonly campaigns: readonly CampaignDailyBudgetBreakdown[];
};

export type BudgetSimulationResult = {
  readonly before: AccountDailyBudgetSummary;
  readonly after: AccountDailyBudgetSummary;
  readonly allowed: boolean;
  readonly reason?: string | undefined;
};

function isActive(status: string): boolean {
  return status.toUpperCase() === "ACTIVE";
}

function positiveFinite(value: number | null | undefined): number | undefined {
  if (
    value !== null &&
    value !== undefined &&
    Number.isFinite(value) &&
    value > 0
  ) {
    return value;
  }
  return undefined;
}

function groupAdGroupsByCampaign(
  adGroups: readonly PinterestAdGroup[],
): Map<string, PinterestAdGroup[]> {
  const byCampaign = new Map<string, PinterestAdGroup[]>();
  for (const group of adGroups) {
    const campaignId = group.campaign_id;
    if (campaignId === null || campaignId === undefined) continue;
    const list = byCampaign.get(campaignId) ?? [];
    list.push(group);
    byCampaign.set(campaignId, list);
  }
  return byCampaign;
}

function evaluateCampaignDailyBudget(
  campaign: PinterestCampaign,
  campaignAdGroups: readonly PinterestAdGroup[],
): {
  readonly breakdown: CampaignDailyBudgetBreakdown;
  readonly uncappedIds: readonly string[];
} {
  if (!isActive(campaign.status)) {
    return {
      breakdown: {
        campaignId: campaign.id,
        campaignName: campaign.name,
        status: campaign.status,
        effectiveDailyMicros: 0,
        source: "inactive",
        uncappedAdGroupIds: [],
      },
      uncappedIds: [],
    };
  }

  const dailyCap = positiveFinite(campaign.daily_spend_cap);
  if (dailyCap !== undefined) {
    return {
      breakdown: {
        campaignId: campaign.id,
        campaignName: campaign.name,
        status: campaign.status,
        effectiveDailyMicros: dailyCap,
        source: "campaign_cap",
        uncappedAdGroupIds: [],
      },
      uncappedIds: [],
    };
  }

  const activeGroups = campaignAdGroups.filter((group) =>
    isActive(group.status),
  );
  if (activeGroups.length === 0) {
    const hasLifetimeCap =
      positiveFinite(campaign.lifetime_spend_cap) !== undefined;
    return {
      breakdown: {
        campaignId: campaign.id,
        campaignName: campaign.name,
        status: campaign.status,
        effectiveDailyMicros: 0,
        source: hasLifetimeCap ? "campaign_cap" : "uncapped",
        uncappedAdGroupIds: [],
      },
      uncappedIds: hasLifetimeCap ? [] : [`campaign:${campaign.id}`],
    };
  }

  let groupTotal = 0;
  const uncappedGroups: string[] = [];
  for (const group of activeGroups) {
    const budgetType = (group.budget_type ?? "DAILY").toUpperCase();
    const budget = positiveFinite(group.budget_in_micro_currency);
    if (budgetType === "DAILY" && budget !== undefined) {
      groupTotal += budget;
    } else if (budgetType !== "LIFETIME" || budget === undefined) {
      uncappedGroups.push(group.id);
    }
  }

  return {
    breakdown: {
      campaignId: campaign.id,
      campaignName: campaign.name,
      status: campaign.status,
      effectiveDailyMicros: groupTotal,
      source: uncappedGroups.length > 0 ? "uncapped" : "ad_groups",
      uncappedAdGroupIds: uncappedGroups,
    },
    uncappedIds: uncappedGroups.map((id) => `ad_group:${id}`),
  };
}

/**
 * Computes combined active daily spend exposure across all campaigns and ad groups.
 */
export function computeAccountDailyBudget(
  campaigns: readonly PinterestCampaign[],
  adGroups: readonly PinterestAdGroup[],
  limitMicros = DEFAULT_MAX_DAILY_BUDGET_MICROS,
): AccountDailyBudgetSummary {
  const adGroupsByCampaign = groupAdGroupsByCampaign(adGroups);
  let activeDailyMicros = 0;
  const uncappedActiveIds: string[] = [];
  const breakdown: CampaignDailyBudgetBreakdown[] = [];

  for (const campaign of campaigns) {
    const result = evaluateCampaignDailyBudget(
      campaign,
      adGroupsByCampaign.get(campaign.id) ?? [],
    );
    activeDailyMicros += result.breakdown.effectiveDailyMicros;
    uncappedActiveIds.push(...result.uncappedIds);
    breakdown.push(result.breakdown);
  }

  return {
    activeDailyMicros,
    limitMicros,
    remainingMicros: limitMicros - activeDailyMicros,
    exceeded: activeDailyMicros > limitMicros,
    uncappedActiveIds,
    campaigns: breakdown,
  };
}

export type CampaignBudgetPatch = {
  readonly id?: string | undefined;
  readonly name?: string | undefined;
  readonly status?: string | undefined;
  readonly daily_spend_cap?: number | null | undefined;
  readonly lifetime_spend_cap?: number | null | undefined;
};

export type AdGroupBudgetPatch = {
  readonly id?: string | undefined;
  readonly campaign_id?: string | undefined;
  readonly name?: string | undefined;
  readonly status?: string | undefined;
  readonly budget_type?: string | null | undefined;
  readonly budget_in_micro_currency?: number | null | undefined;
};

function evaluateBudgetSimulation(
  before: AccountDailyBudgetSummary,
  after: AccountDailyBudgetSummary,
): BudgetSimulationResult {
  if (after.exceeded) {
    return {
      before,
      after,
      allowed: false,
      reason: `Projected active daily budget ${formatMicrosUsd(after.activeDailyMicros)}/day exceeds the ${formatMicrosUsd(after.limitMicros)}/day cap (was ${formatMicrosUsd(before.activeDailyMicros)}/day).`,
    };
  }
  const newUncapped = after.uncappedActiveIds.filter(
    (id) => !before.uncappedActiveIds.includes(id),
  );
  if (newUncapped.length > 0) {
    return {
      before,
      after,
      allowed: false,
      reason: `Mutation would activate an uncapped entity (${newUncapped.join(", ")}) without a daily budget cap. Set a daily_spend_cap or DAILY budget_in_micro_currency <= ${formatMicrosUsd(after.limitMicros)}/day.`,
    };
  }
  return { before, after, allowed: true };
}

function mergeCampaignPatch(
  existing: PinterestCampaign,
  patch: CampaignBudgetPatch,
): PinterestCampaign {
  return {
    ...existing,
    name: patch.name ?? existing.name,
    status: patch.status ?? existing.status,
    daily_spend_cap:
      patch.daily_spend_cap === undefined
        ? existing.daily_spend_cap
        : patch.daily_spend_cap,
    lifetime_spend_cap:
      patch.lifetime_spend_cap === undefined
        ? existing.lifetime_spend_cap
        : patch.lifetime_spend_cap,
  };
}

function mergeAdGroupPatch(
  existing: PinterestAdGroup,
  patch: AdGroupBudgetPatch,
): PinterestAdGroup {
  return {
    ...existing,
    campaign_id: patch.campaign_id ?? existing.campaign_id,
    name: patch.name ?? existing.name,
    status: patch.status ?? existing.status,
    budget_type:
      patch.budget_type === undefined
        ? existing.budget_type
        : patch.budget_type,
    budget_in_micro_currency:
      patch.budget_in_micro_currency === undefined
        ? existing.budget_in_micro_currency
        : patch.budget_in_micro_currency,
  };
}

export function simulateCampaignBudgetChange(input: {
  readonly campaigns: readonly PinterestCampaign[];
  readonly adGroups: readonly PinterestAdGroup[];
  readonly patches: readonly CampaignBudgetPatch[];
  readonly limitMicros?: number | undefined;
}): BudgetSimulationResult {
  const limit = input.limitMicros ?? DEFAULT_MAX_DAILY_BUDGET_MICROS;
  const before = computeAccountDailyBudget(
    input.campaigns,
    input.adGroups,
    limit,
  );
  const nextCampaigns: PinterestCampaign[] = input.campaigns.map((c) => ({
    ...c,
  }));

  for (const [index, patch] of input.patches.entries()) {
    const existingIndex =
      patch.id === undefined
        ? -1
        : nextCampaigns.findIndex((c) => c.id === patch.id);
    const existing = nextCampaigns[existingIndex];
    if (existing === undefined) {
      nextCampaigns.push({
        id: patch.id ?? `new-campaign-${String(index + 1)}`,
        name: patch.name ?? `New Campaign ${String(index + 1)}`,
        status: patch.status ?? "ACTIVE",
        daily_spend_cap: patch.daily_spend_cap ?? null,
        lifetime_spend_cap: patch.lifetime_spend_cap ?? null,
      });
    } else {
      nextCampaigns[existingIndex] = mergeCampaignPatch(existing, patch);
    }
  }

  const after = computeAccountDailyBudget(nextCampaigns, input.adGroups, limit);
  return evaluateBudgetSimulation(before, after);
}

export function simulateAdGroupBudgetChange(input: {
  readonly campaigns: readonly PinterestCampaign[];
  readonly adGroups: readonly PinterestAdGroup[];
  readonly patches: readonly AdGroupBudgetPatch[];
  readonly limitMicros?: number | undefined;
}): BudgetSimulationResult {
  const limit = input.limitMicros ?? DEFAULT_MAX_DAILY_BUDGET_MICROS;
  const before = computeAccountDailyBudget(
    input.campaigns,
    input.adGroups,
    limit,
  );
  const nextAdGroups: PinterestAdGroup[] = input.adGroups.map((g) => ({
    ...g,
  }));

  for (const [index, patch] of input.patches.entries()) {
    const existingIndex =
      patch.id === undefined
        ? -1
        : nextAdGroups.findIndex((g) => g.id === patch.id);
    const existing = nextAdGroups[existingIndex];
    if (existing === undefined) {
      nextAdGroups.push({
        id: patch.id ?? `new-ad-group-${String(index + 1)}`,
        campaign_id: patch.campaign_id ?? null,
        name: patch.name ?? `New Ad Group ${String(index + 1)}`,
        status: patch.status ?? "ACTIVE",
        budget_type: patch.budget_type ?? "DAILY",
        budget_in_micro_currency: patch.budget_in_micro_currency ?? null,
      });
    } else {
      nextAdGroups[existingIndex] = mergeAdGroupPatch(existing, patch);
    }
  }

  const after = computeAccountDailyBudget(input.campaigns, nextAdGroups, limit);
  return evaluateBudgetSimulation(before, after);
}
