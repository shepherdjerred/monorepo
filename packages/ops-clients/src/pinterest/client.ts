import type { z } from "zod";
import {
  fetchAdAccountAnalytics,
  fetchEntityAnalytics,
  fetchTargetingAnalytics,
  type PinterestAnalyticsQuery,
  type PinterestTargetingAnalyticsQuery,
} from "./analytics.ts";
import {
  PinterestHttpTransport,
  unwrapBatchResponse,
  type PinterestBatchResult,
  type PinterestClientOptions,
  type PinterestQueryMap,
} from "./http.ts";
import {
  PinterestAdAccountSchema,
  PinterestAdGroupSchema,
  PinterestAdSchema,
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
  type PinterestJsonObject,
  type PinterestKeyword,
  type PinterestPageVisitEvent,
  type PinterestPin,
} from "./schemas.ts";

const DEFAULT_ENTITY_STATUSES = ["ACTIVE", "PAUSED", "ARCHIVED"] as const;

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
        entity_statuses: (options.statuses ?? DEFAULT_ENTITY_STATUSES).join(
          ",",
        ),
        campaign_ids: options.campaignIds?.join(","),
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
        entity_statuses: (options.statuses ?? DEFAULT_ENTITY_STATUSES).join(
          ",",
        ),
        campaign_ids: options.campaignIds?.join(","),
        ad_group_ids: options.adGroupIds?.join(","),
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
        entity_statuses: (options.statuses ?? DEFAULT_ENTITY_STATUSES).join(
          ",",
        ),
        campaign_ids: options.campaignIds?.join(","),
        ad_group_ids: options.adGroupIds?.join(","),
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
    return fetchAdAccountAnalytics(this.http, adAccountId, query);
  }

  getEntityAnalytics(
    adAccountId: string,
    level: Exclude<PinterestAnalyticsLevel, "account">,
    entityIds: readonly string[],
    query: PinterestAnalyticsQuery,
  ): Promise<PinterestAnalyticsRow[]> {
    return fetchEntityAnalytics({
      http: this.http,
      adAccountId,
      level,
      entityIds,
      query,
    });
  }

  getTargetingAnalytics(
    adAccountId: string,
    level: PinterestAnalyticsLevel,
    query: PinterestTargetingAnalyticsQuery,
  ): Promise<PinterestAnalyticsRow[]> {
    return fetchTargetingAnalytics({
      http: this.http,
      adAccountId,
      level,
      query,
    });
  }

  private async mutateAccountBatch<T extends z.ZodType>(
    adAccountId: string,
    endpoint: string,
    itemSchema: T,
    opts: {
      readonly method: "POST" | "PATCH";
      readonly payloads: readonly PinterestJsonObject[];
      readonly context: string;
    },
  ): Promise<PinterestBatchResult<z.infer<T>>> {
    const apiPath = `/ad_accounts/${encodeURIComponent(adAccountId)}/${endpoint}`;
    const raw = await this.http.requestRaw(opts.method, apiPath, {
      body: opts.payloads,
    });
    const parsed = createPinterestBatchResponseSchema(itemSchema).parse(raw);
    return unwrapBatchResponse(parsed, opts.context);
  }

  createCampaigns(
    adAccountId: string,
    payloads: readonly PinterestJsonObject[],
  ): Promise<PinterestBatchResult<PinterestCampaign>> {
    return this.mutateAccountBatch(
      adAccountId,
      "campaigns",
      PinterestCampaignSchema,
      { method: "POST", payloads, context: "createCampaigns" },
    );
  }

  updateCampaigns(
    adAccountId: string,
    payloads: readonly PinterestJsonObject[],
  ): Promise<PinterestBatchResult<PinterestCampaign>> {
    return this.mutateAccountBatch(
      adAccountId,
      "campaigns",
      PinterestCampaignSchema,
      { method: "PATCH", payloads, context: "updateCampaigns" },
    );
  }

  createAdGroups(
    adAccountId: string,
    payloads: readonly PinterestJsonObject[],
  ): Promise<PinterestBatchResult<PinterestAdGroup>> {
    return this.mutateAccountBatch(
      adAccountId,
      "ad_groups",
      PinterestAdGroupSchema,
      { method: "POST", payloads, context: "createAdGroups" },
    );
  }

  updateAdGroups(
    adAccountId: string,
    payloads: readonly PinterestJsonObject[],
  ): Promise<PinterestBatchResult<PinterestAdGroup>> {
    return this.mutateAccountBatch(
      adAccountId,
      "ad_groups",
      PinterestAdGroupSchema,
      { method: "PATCH", payloads, context: "updateAdGroups" },
    );
  }

  createAds(
    adAccountId: string,
    payloads: readonly PinterestJsonObject[],
  ): Promise<PinterestBatchResult<PinterestAd>> {
    return this.mutateAccountBatch(adAccountId, "ads", PinterestAdSchema, {
      method: "POST",
      payloads,
      context: "createAds",
    });
  }

  updateAds(
    adAccountId: string,
    payloads: readonly PinterestJsonObject[],
  ): Promise<PinterestBatchResult<PinterestAd>> {
    return this.mutateAccountBatch(adAccountId, "ads", PinterestAdSchema, {
      method: "PATCH",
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
