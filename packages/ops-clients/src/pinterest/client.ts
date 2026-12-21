import { z } from "zod";
import {
  PinterestHttpTransport,
  chunkIds,
  unwrapBatchResponse,
  type PinterestBatchResult,
  type PinterestClientOptions,
  type PinterestQueryMap,
} from "./http.ts";
import {
  PINTEREST_DEFAULT_ANALYTICS_COLUMNS,
  PinterestAdAccountSchema,
  PinterestAdGroupSchema,
  PinterestAdSchema,
  PinterestAnalyticsRowSchema,
  PinterestAudienceSchema,
  PinterestBoardSchema,
  PinterestCampaignSchema,
  PinterestConversionTagSchema,
  PinterestCreatePinInputSchema,
  PinterestKeywordSchema,
  PinterestPageVisitEventSchema,
  PinterestPinSchema,
  createPinterestBatchResponseSchema,
  type PinterestAd,
  type PinterestAdAccount,
  type PinterestAdGroup,
  type PinterestAnalyticsLevel,
  type PinterestAnalyticsRow,
  type PinterestAudience,
  type PinterestBoard,
  type PinterestCampaign,
  type PinterestConversionTag,
  type PinterestCreatePinInput,
  type PinterestGranularity,
  type PinterestJsonObject,
  type PinterestKeyword,
  type PinterestPageVisitEvent,
  type PinterestPin,
  type PinterestTargetingType,
} from "./schemas.ts";

const DEFAULT_ENTITY_STATUSES = ["ACTIVE", "PAUSED", "ARCHIVED"] as const;

export type PinterestAnalyticsQuery = {
  readonly startDate: string;
  readonly endDate: string;
  readonly granularity?: PinterestGranularity | undefined;
  readonly columns?: readonly string[] | undefined;
};

export type PinterestTargetingAnalyticsQuery = PinterestAnalyticsQuery & {
  readonly targetingTypes: readonly PinterestTargetingType[];
  readonly entityIds?: readonly string[] | undefined;
};

export type PinterestListOptions = {
  readonly statuses?: readonly string[] | undefined;
  readonly campaignIds?: readonly string[] | undefined;
  readonly adGroupIds?: readonly string[] | undefined;
};

export class PinterestClient {
  private readonly http: PinterestHttpTransport;

  constructor(options: PinterestClientOptions) {
    this.http = new PinterestHttpTransport(options);
  }

  requestRaw(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    apiPath: string,
    options?: {
      readonly query?: PinterestQueryMap | undefined;
      readonly body?: unknown;
    },
  ): Promise<unknown> {
    return this.http.requestRaw(method, apiPath, options);
  }

  listAdAccounts(): Promise<PinterestAdAccount[]> {
    return this.http.fetchPaged("/ad_accounts", PinterestAdAccountSchema);
  }

  getAdAccount(adAccountId: string): Promise<PinterestAdAccount> {
    return this.http.getJson(
      `/ad_accounts/${encodeURIComponent(adAccountId)}`,
      PinterestAdAccountSchema,
    );
  }

  listCampaigns(
    adAccountId: string,
    options: PinterestListOptions = {},
  ): Promise<PinterestCampaign[]> {
    return this.http.fetchPaged(
      `/ad_accounts/${encodeURIComponent(adAccountId)}/campaigns`,
      PinterestCampaignSchema,
      {
        entity_statuses: options.statuses ?? DEFAULT_ENTITY_STATUSES,
        campaign_ids: options.campaignIds,
      },
    );
  }

  listAdGroups(
    adAccountId: string,
    options: PinterestListOptions = {},
  ): Promise<PinterestAdGroup[]> {
    return this.http.fetchPaged(
      `/ad_accounts/${encodeURIComponent(adAccountId)}/ad_groups`,
      PinterestAdGroupSchema,
      {
        entity_statuses: options.statuses ?? DEFAULT_ENTITY_STATUSES,
        campaign_ids: options.campaignIds,
        ad_group_ids: options.adGroupIds,
      },
    );
  }

  listAds(
    adAccountId: string,
    options: PinterestListOptions = {},
  ): Promise<PinterestAd[]> {
    return this.http.fetchPaged(
      `/ad_accounts/${encodeURIComponent(adAccountId)}/ads`,
      PinterestAdSchema,
      {
        entity_statuses: options.statuses ?? DEFAULT_ENTITY_STATUSES,
        campaign_ids: options.campaignIds,
        ad_group_ids: options.adGroupIds,
      },
    );
  }

  getPin(pinId: string): Promise<PinterestPin> {
    return this.http.getJson(
      `/pins/${encodeURIComponent(pinId)}`,
      PinterestPinSchema,
    );
  }

  listPins(): Promise<PinterestPin[]> {
    return this.http.fetchPaged("/pins", PinterestPinSchema);
  }

  listBoards(): Promise<PinterestBoard[]> {
    return this.http.fetchPaged("/boards", PinterestBoardSchema);
  }

  listBoardPins(boardId: string): Promise<PinterestPin[]> {
    return this.http.fetchPaged(
      `/boards/${encodeURIComponent(boardId)}/pins`,
      PinterestPinSchema,
    );
  }

  listAudiences(adAccountId: string): Promise<PinterestAudience[]> {
    return this.http.fetchPaged(
      `/ad_accounts/${encodeURIComponent(adAccountId)}/audiences`,
      PinterestAudienceSchema,
    );
  }

  listConversionTags(adAccountId: string): Promise<PinterestConversionTag[]> {
    return this.http.fetchPaged(
      `/ad_accounts/${encodeURIComponent(adAccountId)}/conversion_tags`,
      PinterestConversionTagSchema,
    );
  }

  listPageVisitEvents(adAccountId: string): Promise<PinterestPageVisitEvent[]> {
    return this.http.fetchPaged(
      `/ad_accounts/${encodeURIComponent(adAccountId)}/conversion_tags/page_visit`,
      PinterestPageVisitEventSchema,
    );
  }

  listKeywords(
    adAccountId: string,
    parentId: string,
  ): Promise<PinterestKeyword[]> {
    return this.http.fetchPaged(
      `/ad_accounts/${encodeURIComponent(adAccountId)}/keywords`,
      PinterestKeywordSchema,
      { parent_id: parentId },
    );
  }

  getAdAccountAnalytics(
    adAccountId: string,
    query: PinterestAnalyticsQuery,
  ): Promise<PinterestAnalyticsRow[]> {
    const columns = query.columns ?? PINTEREST_DEFAULT_ANALYTICS_COLUMNS;
    return this.http.getJson(
      `/ad_accounts/${encodeURIComponent(adAccountId)}/analytics`,
      z.array(PinterestAnalyticsRowSchema),
      {
        start_date: query.startDate,
        end_date: query.endDate,
        columns: columns.join(","),
        granularity: query.granularity ?? "DAY",
      },
    );
  }

  async getEntityAnalytics(
    adAccountId: string,
    level: Exclude<PinterestAnalyticsLevel, "account">,
    entityIds: readonly string[],
    query: PinterestAnalyticsQuery,
  ): Promise<PinterestAnalyticsRow[]> {
    if (entityIds.length === 0) return [];
    const endpointByLevel = {
      campaign: { segment: "campaigns/analytics", param: "campaign_ids" },
      ad_group: { segment: "ad_groups/analytics", param: "ad_group_ids" },
      ad: { segment: "ads/analytics", param: "ad_ids" },
    } as const;
    const config = endpointByLevel[level];
    const columns = query.columns ?? PINTEREST_DEFAULT_ANALYTICS_COLUMNS;
    const rows: PinterestAnalyticsRow[] = [];

    for (const chunk of chunkIds(entityIds)) {
      const batch = await this.http.getJson(
        `/ad_accounts/${encodeURIComponent(adAccountId)}/${config.segment}`,
        z.array(PinterestAnalyticsRowSchema),
        {
          start_date: query.startDate,
          end_date: query.endDate,
          [config.param]: chunk.join(","),
          columns: columns.join(","),
          granularity: query.granularity ?? "DAY",
        },
      );
      rows.push(...batch);
    }
    return rows;
  }

  async getTargetingAnalytics(
    adAccountId: string,
    level: PinterestAnalyticsLevel,
    query: PinterestTargetingAnalyticsQuery,
  ): Promise<PinterestAnalyticsRow[]> {
    const columns = query.columns ?? PINTEREST_DEFAULT_ANALYTICS_COLUMNS;
    const baseQuery: PinterestQueryMap = {
      start_date: query.startDate,
      end_date: query.endDate,
      targeting_types: query.targetingTypes.join(","),
      columns: columns.join(","),
      granularity: query.granularity ?? "TOTAL",
    };

    if (level === "account") {
      return this.http.getJson(
        `/ad_accounts/${encodeURIComponent(adAccountId)}/targeting_analytics`,
        z.array(PinterestAnalyticsRowSchema),
        baseQuery,
      );
    }

    const ids = query.entityIds ?? [];
    if (ids.length === 0) return [];
    const endpointByLevel = {
      campaign: {
        segment: "campaigns/targeting_analytics",
        param: "campaign_ids",
      },
      ad_group: {
        segment: "ad_groups/targeting_analytics",
        param: "ad_group_ids",
      },
      ad: { segment: "ads/targeting_analytics", param: "ad_ids" },
    } as const;
    const config = endpointByLevel[level];
    const rows: PinterestAnalyticsRow[] = [];
    for (const chunk of chunkIds(ids)) {
      const batch = await this.http.getJson(
        `/ad_accounts/${encodeURIComponent(adAccountId)}/${config.segment}`,
        z.array(PinterestAnalyticsRowSchema),
        { ...baseQuery, [config.param]: chunk.join(",") },
      );
      rows.push(...batch);
    }
    return rows;
  }

  private async batchMutate<T extends z.ZodType>(input: {
    readonly method: "POST" | "PATCH";
    readonly apiPath: string;
    readonly itemSchema: T;
    readonly payloads: readonly PinterestJsonObject[];
    readonly context: string;
  }): Promise<PinterestBatchResult<z.infer<T>>> {
    const raw = await this.http.requestRaw(input.method, input.apiPath, {
      body: input.payloads,
    });
    const parsed = createPinterestBatchResponseSchema(input.itemSchema).parse(
      raw,
    );
    return unwrapBatchResponse(parsed, input.context);
  }

  createCampaigns(
    adAccountId: string,
    payloads: readonly PinterestJsonObject[],
  ): Promise<PinterestBatchResult<PinterestCampaign>> {
    return this.batchMutate({
      method: "POST",
      apiPath: `/ad_accounts/${encodeURIComponent(adAccountId)}/campaigns`,
      itemSchema: PinterestCampaignSchema,
      payloads,
      context: "createCampaigns",
    });
  }

  updateCampaigns(
    adAccountId: string,
    payloads: readonly PinterestJsonObject[],
  ): Promise<PinterestBatchResult<PinterestCampaign>> {
    return this.batchMutate({
      method: "PATCH",
      apiPath: `/ad_accounts/${encodeURIComponent(adAccountId)}/campaigns`,
      itemSchema: PinterestCampaignSchema,
      payloads,
      context: "updateCampaigns",
    });
  }

  createAdGroups(
    adAccountId: string,
    payloads: readonly PinterestJsonObject[],
  ): Promise<PinterestBatchResult<PinterestAdGroup>> {
    return this.batchMutate({
      method: "POST",
      apiPath: `/ad_accounts/${encodeURIComponent(adAccountId)}/ad_groups`,
      itemSchema: PinterestAdGroupSchema,
      payloads,
      context: "createAdGroups",
    });
  }

  updateAdGroups(
    adAccountId: string,
    payloads: readonly PinterestJsonObject[],
  ): Promise<PinterestBatchResult<PinterestAdGroup>> {
    return this.batchMutate({
      method: "PATCH",
      apiPath: `/ad_accounts/${encodeURIComponent(adAccountId)}/ad_groups`,
      itemSchema: PinterestAdGroupSchema,
      payloads,
      context: "updateAdGroups",
    });
  }

  createAds(
    adAccountId: string,
    payloads: readonly PinterestJsonObject[],
  ): Promise<PinterestBatchResult<PinterestAd>> {
    return this.batchMutate({
      method: "POST",
      apiPath: `/ad_accounts/${encodeURIComponent(adAccountId)}/ads`,
      itemSchema: PinterestAdSchema,
      payloads,
      context: "createAds",
    });
  }

  updateAds(
    adAccountId: string,
    payloads: readonly PinterestJsonObject[],
  ): Promise<PinterestBatchResult<PinterestAd>> {
    return this.batchMutate({
      method: "PATCH",
      apiPath: `/ad_accounts/${encodeURIComponent(adAccountId)}/ads`,
      itemSchema: PinterestAdSchema,
      payloads,
      context: "updateAds",
    });
  }

  async createPin(input: PinterestCreatePinInput): Promise<PinterestPin> {
    const validated = PinterestCreatePinInputSchema.parse(input);
    const raw = await this.http.requestRaw("POST", "/pins", {
      body: validated,
    });
    return PinterestPinSchema.parse(raw);
  }

  async updatePin(
    pinId: string,
    patch: PinterestJsonObject,
  ): Promise<PinterestPin> {
    const raw = await this.http.requestRaw(
      "PATCH",
      `/pins/${encodeURIComponent(pinId)}`,
      { body: patch },
    );
    return PinterestPinSchema.parse(raw);
  }

  async deletePin(pinId: string): Promise<void> {
    await this.http.requestRaw("DELETE", `/pins/${encodeURIComponent(pinId)}`);
  }

  async createBoard(payload: PinterestJsonObject): Promise<PinterestBoard> {
    const raw = await this.http.requestRaw("POST", "/boards", {
      body: payload,
    });
    return PinterestBoardSchema.parse(raw);
  }

  async updateBoard(
    boardId: string,
    patch: PinterestJsonObject,
  ): Promise<PinterestBoard> {
    const raw = await this.http.requestRaw(
      "PATCH",
      `/boards/${encodeURIComponent(boardId)}`,
      { body: patch },
    );
    return PinterestBoardSchema.parse(raw);
  }

  createKeywords(
    adAccountId: string,
    payload: PinterestJsonObject,
  ): Promise<unknown> {
    return this.http.requestRaw(
      "POST",
      `/ad_accounts/${encodeURIComponent(adAccountId)}/keywords`,
      { body: payload },
    );
  }

  updateKeywords(
    adAccountId: string,
    payload: PinterestJsonObject,
  ): Promise<unknown> {
    return this.http.requestRaw(
      "PATCH",
      `/ad_accounts/${encodeURIComponent(adAccountId)}/keywords`,
      { body: payload },
    );
  }

  async createAudience(
    adAccountId: string,
    payload: PinterestJsonObject,
  ): Promise<PinterestAudience> {
    const raw = await this.http.requestRaw(
      "POST",
      `/ad_accounts/${encodeURIComponent(adAccountId)}/audiences`,
      { body: payload },
    );
    return PinterestAudienceSchema.parse(raw);
  }

  async updateAudience(
    adAccountId: string,
    audienceId: string,
    patch: PinterestJsonObject,
  ): Promise<PinterestAudience> {
    const raw = await this.http.requestRaw(
      "PATCH",
      `/ad_accounts/${encodeURIComponent(adAccountId)}/audiences/${encodeURIComponent(audienceId)}`,
      { body: patch },
    );
    return PinterestAudienceSchema.parse(raw);
  }
}
