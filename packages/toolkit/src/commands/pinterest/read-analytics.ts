import { formatJson } from "#lib/output/formatter.ts";
import { resolvePinterestDateRange } from "@shepherdjerred/ops-clients/pinterest/http.ts";
import type {
  PinterestAnalyticsLevel,
  PinterestGranularity,
  PinterestTargetingType,
} from "@shepherdjerred/ops-clients/pinterest/schemas.ts";
import {
  getPinterestClient,
  resolveAccountId,
  type PinterestBaseOptions,
} from "./client.ts";
import { formatAnalyticsMarkdown } from "./format.ts";
import {
  formatAudiencesMarkdown,
  formatKeywordsMarkdown,
  formatTagsMarkdown,
} from "./format-assets.ts";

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
