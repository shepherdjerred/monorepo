import { z } from "zod";
import type { ServiceAccountKey } from "#lib/gsc/auth.ts";

export const GscDimensionSchema = z.enum([
  "query",
  "page",
  "country",
  "device",
  "date",
  "searchAppearance",
]);
export type GscDimension = z.infer<typeof GscDimensionSchema>;

export const GscSearchTypeSchema = z.enum([
  "web",
  "image",
  "video",
  "news",
  "discover",
  "googleNews",
]);
export type GscSearchType = z.infer<typeof GscSearchTypeSchema>;

export const GscDataStateSchema = z.enum(["final", "all"]);
export type GscDataState = z.infer<typeof GscDataStateSchema>;

export const GscSincePresetSchema = z.enum(["7d", "28d", "90d", "12m"]);
export type GscSincePreset = z.infer<typeof GscSincePresetSchema>;

export const GscFilterOperatorSchema = z.enum([
  "contains",
  "equals",
  "notContains",
  "notEquals",
  "includingRegex",
  "excludingRegex",
]);
export type GscFilterOperator = z.infer<typeof GscFilterOperatorSchema>;

export type GscDimensionFilter = {
  readonly dimension: GscDimension;
  readonly operator: GscFilterOperator;
  readonly expression: string;
};

export type GscDimensionFilterGroup = {
  readonly groupType?: "and" | undefined;
  readonly filters: readonly GscDimensionFilter[];
};

const GscSiteSchema = z.object({
  siteUrl: z.string().min(1),
  permissionLevel: z.string().min(1),
});
export type GscSite = z.infer<typeof GscSiteSchema>;

export const ListSitesResponseSchema = z.object({
  siteEntry: z.array(GscSiteSchema).optional(),
});

const SearchAnalyticsRowSchema = z.object({
  keys: z.array(z.string()).optional(),
  clicks: z.number(),
  impressions: z.number(),
  ctr: z.number(),
  position: z.number(),
});
export type SearchAnalyticsRow = z.infer<typeof SearchAnalyticsRowSchema>;

export const SearchAnalyticsResponseSchema = z.object({
  rows: z.array(SearchAnalyticsRowSchema).optional(),
  responseAggregationType: z.string().optional(),
});
export type SearchAnalyticsResponse = {
  readonly rows: readonly SearchAnalyticsRow[];
  readonly responseAggregationType?: string | undefined;
};

export const UrlInspectionResponseSchema = z.looseObject({
  inspectionResult: z.looseObject({
    inspectionResultLink: z.string().optional(),
    indexStatusResult: z
      .looseObject({
        verdict: z.string().optional(),
        coverageState: z.string().optional(),
        robotsTxtState: z.string().optional(),
        indexingState: z.string().optional(),
        lastCrawlTime: z.string().optional(),
        pageFetchState: z.string().optional(),
        googleCanonical: z.string().optional(),
        userCanonical: z.string().optional(),
        crawledAs: z.string().optional(),
        referringUrls: z.array(z.string()).optional(),
        sitemap: z.array(z.string()).optional(),
      })
      .optional(),
    mobileUsabilityResult: z
      .looseObject({
        verdict: z.string().optional(),
        issues: z
          .array(
            z.looseObject({
              issueType: z.string().optional(),
              severity: z.string().optional(),
              message: z.string().optional(),
            }),
          )
          .optional(),
      })
      .optional(),
    richResultsResult: z
      .looseObject({
        verdict: z.string().optional(),
        detectedItems: z
          .array(
            z.looseObject({
              richResultType: z.string().optional(),
              items: z
                .array(z.looseObject({ name: z.string().optional() }))
                .optional(),
            }),
          )
          .optional(),
      })
      .optional(),
  }),
});
export type UrlInspectionResponse = z.infer<typeof UrlInspectionResponseSchema>;

const CountLikeSchema = z.union([z.number(), z.string()]);
const GscSitemapContentSchema = z.object({
  type: z.string().optional(),
  submitted: CountLikeSchema.optional(),
  indexed: CountLikeSchema.optional(),
});
export const GscSitemapSchema = z.looseObject({
  path: z.string().min(1),
  lastSubmitted: z.string().optional(),
  isPending: z.boolean().optional(),
  isSitemapsIndex: z.boolean().optional(),
  type: z.string().optional(),
  lastDownloaded: z.string().optional(),
  warnings: CountLikeSchema.optional(),
  errors: CountLikeSchema.optional(),
  contents: z.array(GscSitemapContentSchema).optional(),
});
export type GscSitemap = z.infer<typeof GscSitemapSchema>;
export const ListSitemapsResponseSchema = z.object({
  sitemap: z.array(GscSitemapSchema).optional(),
});

export type SearchAnalyticsQueryParams = {
  readonly startDate: string;
  readonly endDate: string;
  readonly dimensions?: readonly GscDimension[] | undefined;
  readonly type?: GscSearchType | undefined;
  readonly dimensionFilterGroups?:
    | readonly GscDimensionFilterGroup[]
    | undefined;
  readonly rowLimit?: number | undefined;
  readonly startRow?: number | undefined;
  readonly dataState?: GscDataState | undefined;
};

export type DateRangeInput = {
  readonly since?: string | undefined;
  readonly start?: string | undefined;
  readonly end?: string | undefined;
  readonly state?: GscDataState | undefined;
  readonly now?: Date | undefined;
};

export type ResolvedDateRange = {
  readonly startDate: string;
  readonly endDate: string;
};

export type GscClientOptions = {
  readonly serviceAccountKey?: string | ServiceAccountKey | undefined;
  readonly accessToken?: string | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly now?: (() => Date) | undefined;
};
