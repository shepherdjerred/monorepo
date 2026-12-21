import { formatJson } from "#lib/output/formatter.ts";
import {
  DEFAULT_MAX_DAILY_BUDGET_MICROS,
  computeAccountDailyBudget,
  dollarsToMicros,
  formatMicrosUsd,
} from "@shepherdjerred/ops-clients/pinterest/budget.ts";
import { resolvePinterestDateRange } from "@shepherdjerred/ops-clients/pinterest/http.ts";
import type {
  PinterestAnalyticsLevel,
  PinterestGranularity,
  PinterestPin,
  PinterestTargetingType,
} from "@shepherdjerred/ops-clients/pinterest/schemas.ts";
import {
  getPinterestClient,
  resolveAccountId,
  type PinterestBaseOptions,
} from "./client.ts";
import {
  formatAccountsMarkdown,
  formatAdGroupsMarkdown,
  formatAdsMarkdown,
  formatAnalyticsMarkdown,
  formatAudiencesMarkdown,
  formatBoardsMarkdown,
  formatBudgetMarkdown,
  formatCampaignsMarkdown,
  formatKeywordsMarkdown,
  formatPinMarkdown,
  formatPinsMarkdown,
  formatTagsMarkdown,
} from "./format.ts";

export async function pinterestAccountsCommand(
  options: PinterestBaseOptions = {},
): Promise<void> {
  const client = await getPinterestClient(options);
  const accounts = await client.listAdAccounts();
  console.log(
    options.json === true
      ? formatJson(accounts)
      : formatAccountsMarkdown(accounts),
  );
}

export async function pinterestBudgetCommand(
  options: PinterestBaseOptions & {
    readonly maxDailyBudgetDollars?: number | undefined;
  } = {},
): Promise<void> {
  const client = await getPinterestClient(options);
  const accountId = resolveAccountId(options.accountId);
  const [campaigns, adGroups] = await Promise.all([
    client.listCampaigns(accountId),
    client.listAdGroups(accountId),
  ]);
  const limitMicros =
    options.maxDailyBudgetDollars === undefined
      ? DEFAULT_MAX_DAILY_BUDGET_MICROS
      : dollarsToMicros(options.maxDailyBudgetDollars);
  const summary = computeAccountDailyBudget(campaigns, adGroups, limitMicros);
  console.log(
    options.json === true
      ? formatJson({ accountId, ...summary })
      : formatBudgetMarkdown(accountId, summary),
  );
}

export async function pinterestOverviewCommand(
  options: PinterestBaseOptions & {
    readonly since?: string | undefined;
    readonly start?: string | undefined;
    readonly end?: string | undefined;
  } = {},
): Promise<void> {
  const client = await getPinterestClient(options);
  const accountId = resolveAccountId(options.accountId);
  const range = resolvePinterestDateRange({
    since: options.since,
    start: options.start,
    end: options.end,
  });

  const [account, campaigns, adGroups, ads, tags, analytics] =
    await Promise.all([
      client.getAdAccount(accountId),
      client.listCampaigns(accountId),
      client.listAdGroups(accountId),
      client.listAds(accountId),
      client.listConversionTags(accountId),
      client.getAdAccountAnalytics(accountId, {
        ...range,
        granularity: "TOTAL",
      }),
    ]);

  const budget = computeAccountDailyBudget(campaigns, adGroups);
  const rejectedAds = ads.filter(
    (ad) =>
      ad.review_status === "REJECTED" ||
      (ad.rejected_reasons !== null &&
        ad.rejected_reasons !== undefined &&
        ad.rejected_reasons.length > 0),
  );

  if (options.json === true) {
    console.log(
      formatJson({
        account,
        range,
        budget,
        analytics,
        campaigns,
        adGroupCount: adGroups.length,
        adCount: ads.length,
        rejectedAds,
        tags,
      }),
    );
    return;
  }

  const totalRow = analytics[0];
  const spendMicros =
    totalRow?.SPEND_IN_MICRO_DOLLAR ??
    Math.round((totalRow?.SPEND_IN_DOLLAR ?? 0) * 1_000_000);
  const lines = [
    `## Pinterest Overview: ${account.name ?? account.id} (${account.id})`,
    "",
    `- **Range:** ${range.startDate} to ${range.endDate} | **Currency:** ${account.currency ?? "USD"}`,
    `- **Period Spend:** ${formatMicrosUsd(spendMicros)} | **Active Daily Cap:** ${formatMicrosUsd(budget.activeDailyMicros)} / ${formatMicrosUsd(budget.limitMicros)}`,
    `- **Entities:** ${String(campaigns.length)} campaigns, ${String(adGroups.length)} ad groups, ${String(ads.length)} ads (${String(rejectedAds.length)} rejected)`,
    `- **Conversion Tags:** ${tags.map((t) => `${t.id} (${t.status ?? "unknown"})`).join(", ") || "none"}`,
    "",
    formatCampaignsMarkdown(campaigns),
  ];
  if (analytics.length > 0) {
    lines.push("", formatAnalyticsMarkdown("Account Totals", analytics));
  }
  console.log(lines.join("\n"));
}

export async function pinterestCampaignsListCommand(
  options: PinterestBaseOptions & {
    readonly statuses?: readonly string[] | undefined;
    readonly campaignIds?: readonly string[] | undefined;
  } = {},
): Promise<void> {
  const client = await getPinterestClient(options);
  const accountId = resolveAccountId(options.accountId);
  const campaigns = await client.listCampaigns(accountId, {
    statuses: options.statuses,
    campaignIds: options.campaignIds,
  });
  console.log(
    options.json === true
      ? formatJson(campaigns)
      : formatCampaignsMarkdown(campaigns),
  );
}

export async function pinterestAdGroupsListCommand(
  options: PinterestBaseOptions & {
    readonly statuses?: readonly string[] | undefined;
    readonly campaignIds?: readonly string[] | undefined;
    readonly includeTargeting?: boolean | undefined;
  } = {},
): Promise<void> {
  const client = await getPinterestClient(options);
  const accountId = resolveAccountId(options.accountId);
  const adGroups = await client.listAdGroups(accountId, {
    statuses: options.statuses,
    campaignIds: options.campaignIds,
  });
  console.log(
    options.json === true
      ? formatJson(adGroups)
      : formatAdGroupsMarkdown(adGroups, options.includeTargeting === true),
  );
}

export async function pinterestAdsListCommand(
  options: PinterestBaseOptions & {
    readonly statuses?: readonly string[] | undefined;
    readonly campaignIds?: readonly string[] | undefined;
    readonly adGroupIds?: readonly string[] | undefined;
    readonly withPins?: boolean | undefined;
  } = {},
): Promise<void> {
  const client = await getPinterestClient(options);
  const accountId = resolveAccountId(options.accountId);
  const ads = await client.listAds(accountId, {
    statuses: options.statuses,
    campaignIds: options.campaignIds,
    adGroupIds: options.adGroupIds,
  });

  const pinsById = new Map<string, PinterestPin>();
  if (options.withPins === true) {
    const pinIdSet = new Set<string>();
    for (const ad of ads) {
      if (
        ad.pin_id !== null &&
        ad.pin_id !== undefined &&
        ad.pin_id.length > 0
      ) {
        pinIdSet.add(ad.pin_id);
      }
    }
    const pins = await Promise.all(
      [...pinIdSet].map((id) => client.getPin(id)),
    );
    for (const pin of pins) {
      pinsById.set(pin.id, pin);
    }
  }

  if (options.json === true) {
    console.log(
      formatJson(
        options.withPins === true
          ? { ads, pins: Object.fromEntries(pinsById) }
          : ads,
      ),
    );
    return;
  }
  console.log(formatAdsMarkdown(ads, pinsById));
}

export async function pinterestPinGetCommand(
  options: PinterestBaseOptions & { readonly pinId: string },
): Promise<void> {
  const client = await getPinterestClient({
    ...options,
    requireRefreshToken: true,
  });
  const pin = await client.getPin(options.pinId);
  console.log(options.json === true ? formatJson(pin) : formatPinMarkdown(pin));
}

export async function pinterestBoardsListCommand(
  options: PinterestBaseOptions & {
    readonly boardId?: string | undefined;
  } = {},
): Promise<void> {
  const client = await getPinterestClient({
    ...options,
    requireRefreshToken: true,
  });
  if (options.boardId !== undefined) {
    const pins = await client.listBoardPins(options.boardId);
    console.log(
      options.json === true ? formatJson(pins) : formatPinsMarkdown(pins),
    );
    return;
  }
  const boards = await client.listBoards();
  console.log(
    options.json === true ? formatJson(boards) : formatBoardsMarkdown(boards),
  );
}

async function resolveLevelEntityIds(
  client: Awaited<ReturnType<typeof getPinterestClient>>,
  accountId: string,
  level: Exclude<PinterestAnalyticsLevel, "account">,
): Promise<string[]> {
  if (level === "campaign") {
    const campaigns = await client.listCampaigns(accountId);
    return campaigns.map((c) => c.id);
  }
  if (level === "ad_group") {
    const groups = await client.listAdGroups(accountId);
    return groups.map((g) => g.id);
  }
  const ads = await client.listAds(accountId);
  return ads.map((a) => a.id);
}

export async function pinterestAnalyticsCommand(
  options: PinterestBaseOptions & {
    readonly level: PinterestAnalyticsLevel;
    readonly ids?: readonly string[] | undefined;
    readonly since?: string | undefined;
    readonly start?: string | undefined;
    readonly end?: string | undefined;
    readonly granularity?: PinterestGranularity | undefined;
    readonly columns?: readonly string[] | undefined;
  },
): Promise<void> {
  const client = await getPinterestClient(options);
  const accountId = resolveAccountId(options.accountId);
  const range = resolvePinterestDateRange({
    since: options.since,
    start: options.start,
    end: options.end,
  });

  let rows;
  if (options.level === "account") {
    rows = await client.getAdAccountAnalytics(accountId, {
      ...range,
      granularity: options.granularity,
      columns: options.columns,
    });
  } else {
    const ids =
      options.ids !== undefined && options.ids.length > 0
        ? options.ids
        : await resolveLevelEntityIds(client, accountId, options.level);
    rows = await client.getEntityAnalytics(accountId, options.level, ids, {
      ...range,
      granularity: options.granularity,
      columns: options.columns,
    });
  }

  console.log(
    options.json === true
      ? formatJson({ accountId, level: options.level, ...range, rows })
      : formatAnalyticsMarkdown(
          `Pinterest Analytics (${options.level}: ${range.startDate} to ${range.endDate})`,
          rows,
        ),
  );
}

export async function pinterestTargetingCommand(
  options: PinterestBaseOptions & {
    readonly level: PinterestAnalyticsLevel;
    readonly targetingTypes: readonly PinterestTargetingType[];
    readonly ids?: readonly string[] | undefined;
    readonly since?: string | undefined;
    readonly start?: string | undefined;
    readonly end?: string | undefined;
    readonly granularity?: PinterestGranularity | undefined;
  },
): Promise<void> {
  const client = await getPinterestClient(options);
  const accountId = resolveAccountId(options.accountId);
  const range = resolvePinterestDateRange({
    since: options.since,
    start: options.start,
    end: options.end,
  });
  let entityIds = options.ids;
  if (
    options.level !== "account" &&
    (entityIds === undefined || entityIds.length === 0)
  ) {
    entityIds = await resolveLevelEntityIds(client, accountId, options.level);
  }

  const rows = await client.getTargetingAnalytics(accountId, options.level, {
    ...range,
    targetingTypes: options.targetingTypes,
    entityIds,
    granularity: options.granularity,
  });
  console.log(
    options.json === true
      ? formatJson({
          accountId,
          level: options.level,
          targetingTypes: options.targetingTypes,
          ...range,
          rows,
        })
      : formatAnalyticsMarkdown(
          `Pinterest Targeting (${options.targetingTypes.join(",")}: ${range.startDate} to ${range.endDate})`,
          rows,
        ),
  );
}

export async function pinterestAudiencesListCommand(
  options: PinterestBaseOptions = {},
): Promise<void> {
  const client = await getPinterestClient(options);
  const accountId = resolveAccountId(options.accountId);
  const audiences = await client.listAudiences(accountId);
  console.log(
    options.json === true
      ? formatJson(audiences)
      : formatAudiencesMarkdown(audiences),
  );
}

export async function pinterestTagsCommand(
  options: PinterestBaseOptions = {},
): Promise<void> {
  const client = await getPinterestClient(options);
  const accountId = resolveAccountId(options.accountId);
  const [tags, pageVisits] = await Promise.all([
    client.listConversionTags(accountId),
    client.listPageVisitEvents(accountId),
  ]);
  console.log(
    options.json === true
      ? formatJson({ accountId, tags, pageVisits })
      : formatTagsMarkdown(tags, pageVisits),
  );
}

export async function pinterestKeywordsListCommand(
  options: PinterestBaseOptions & { readonly parentId: string },
): Promise<void> {
  const client = await getPinterestClient(options);
  const accountId = resolveAccountId(options.accountId);
  const keywords = await client.listKeywords(accountId, options.parentId);
  console.log(
    options.json === true
      ? formatJson(keywords)
      : formatKeywordsMarkdown(keywords),
  );
}
