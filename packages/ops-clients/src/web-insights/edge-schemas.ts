import { z } from "zod";

export const CloudflareRestErrorItemSchema = z.object({
  code: z.number().optional(),
  message: z.string(),
});

export function cloudflareRestEnvelopeSchema<T extends z.ZodType>(
  resultSchema: T,
) {
  return z.object({
    success: z.boolean(),
    errors: z.array(CloudflareRestErrorItemSchema).nullable().optional(),
    result: resultSchema.optional(),
  });
}

export const CloudflareGraphqlErrorSchema = z.object({
  message: z.string(),
  path: z
    .array(z.union([z.string(), z.number()]))
    .nullable()
    .optional(),
  extensions: z
    .object({
      code: z.string().optional(),
    })
    .optional(),
});

export const CloudflareGraphqlEnvelopeSchema = z.object({
  data: z.unknown().optional(),
  errors: z.array(CloudflareGraphqlErrorSchema).nullable().optional(),
});

export const CloudflareZoneRawSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string(),
  plan: z
    .object({
      name: z.string().optional(),
    })
    .optional(),
  account: z
    .object({
      id: z.string(),
    })
    .optional(),
});

export const CloudflareBotManagementRawSchema = z.object({
  ai_bots_protection: z.string().nullable().optional(),
  ai_training: z.string().nullable().optional(),
  crawler_protection: z.string().nullable().optional(),
  content_bots_protection: z.string().nullable().optional(),
  fight_mode: z.boolean().nullable().optional(),
  enable_js: z.boolean().nullable().optional(),
});

export const CloudflareRumSiteRawSchema = z.object({
  site_tag: z.string(),
  host: z.string().nullable().optional(),
  zone_tag: z.string().nullable().optional(),
  enabled: z.boolean().optional(),
  auto_install: z.boolean().optional(),
  created: z.string().optional(),
  ruleset: z
    .object({
      zone_tag: z.string().optional(),
      zone_name: z.string().optional(),
      enabled: z.boolean().optional(),
    })
    .nullable()
    .optional(),
});

export const CloudflareSpeedReportRawSchema = z.object({
  performanceScore: z.number().nullable().optional(),
  ttfb: z.number().nullable().optional(),
  fcp: z.number().nullable().optional(),
  lcp: z.number().nullable().optional(),
  tti: z.number().nullable().optional(),
  tbt: z.number().nullable().optional(),
  si: z.number().nullable().optional(),
  cls: z.number().nullable().optional(),
  state: z.string().optional(),
  deviceType: z.string().optional(),
});

export const CloudflareSpeedPageRawSchema = z.object({
  pageId: z.string().optional(),
  url: z.string(),
  region: z
    .object({
      value: z.string(),
      label: z.string().optional(),
    })
    .optional(),
  scheduleEnabled: z.boolean().optional(),
  tests: z
    .array(
      z.object({
        id: z.string(),
        date: z.string(),
        url: z.string().optional(),
        mobileReport: CloudflareSpeedReportRawSchema.nullable().optional(),
        desktopReport: CloudflareSpeedReportRawSchema.nullable().optional(),
      }),
    )
    .default([]),
});

export const HttpSummaryGqlDataSchema = z.object({
  viewer: z.object({
    zones: z.array(
      z.object({
        httpRequests1dGroups: z.array(
          z.object({
            dimensions: z.object({
              date: z.string(),
            }),
            sum: z.object({
              requests: z.number(),
              cachedRequests: z.number(),
              pageViews: z.number(),
              bytes: z.number(),
              threats: z.number(),
            }),
            uniq: z.object({
              uniques: z.number(),
            }),
          }),
        ),
      }),
    ),
  }),
});

export const TopHostsGqlDataSchema = z.object({
  viewer: z.object({
    zones: z.array(
      z.object({
        httpRequestsAdaptiveGroups: z.array(
          z.object({
            count: z.number(),
            dimensions: z.object({
              clientRequestHTTPHost: z.string(),
            }),
            sum: z.object({
              edgeResponseBytes: z.number(),
              visits: z.number(),
            }),
          }),
        ),
      }),
    ),
  }),
});

export const TopPathsGqlDataSchema = z.object({
  viewer: z.object({
    zones: z.array(
      z.object({
        httpRequestsAdaptiveGroups: z.array(
          z.object({
            count: z.number(),
            dimensions: z.object({
              clientRequestPath: z.string(),
              edgeResponseStatus: z.number(),
              cacheStatus: z.string(),
            }),
            sum: z.object({
              edgeResponseBytes: z.number(),
            }),
          }),
        ),
      }),
    ),
  }),
});

export const StatusBreakdownGqlDataSchema = z.object({
  viewer: z.object({
    zones: z.array(
      z.object({
        httpRequestsAdaptiveGroups: z.array(
          z.object({
            count: z.number(),
            dimensions: z.object({
              edgeResponseStatus: z.number(),
              cacheStatus: z.string(),
            }),
            sum: z.object({
              edgeResponseBytes: z.number(),
            }),
          }),
        ),
      }),
    ),
  }),
});

export const BotTrafficGqlDataSchema = z.object({
  viewer: z.object({
    zones: z.array(
      z.object({
        httpRequestsAdaptiveGroups: z.array(
          z.object({
            count: z.number(),
            dimensions: z.object({
              userAgent: z.string(),
              edgeResponseStatus: z.number(),
              clientRequestPath: z.string().optional(),
            }),
            sum: z.object({
              edgeResponseBytes: z.number(),
            }),
          }),
        ),
      }),
    ),
  }),
});

export const RumAnalyticsGqlDataSchema = z.object({
  viewer: z.object({
    accounts: z.array(
      z.object({
        rumPageloadEventsAdaptiveGroups: z.array(
          z.object({
            count: z.number(),
            dimensions: z.object({
              siteTag: z.string(),
              requestHost: z.string(),
            }),
            sum: z.object({
              visits: z.number(),
            }),
          }),
        ),
        rumWebVitalsEventsAdaptiveGroups: z.array(
          z.object({
            count: z.number(),
            dimensions: z.object({
              siteTag: z.string(),
            }),
            quantiles: z.object({
              largestContentfulPaintP75: z.number().nullable().optional(),
              interactionToNextPaintP75: z.number().nullable().optional(),
              cumulativeLayoutShiftP75: z.number().nullable().optional(),
              firstContentfulPaintP75: z.number().nullable().optional(),
              timeToFirstByteP75: z.number().nullable().optional(),
            }),
          }),
        ),
      }),
    ),
  }),
});

export const DnsAnalyticsGqlDataSchema = z.object({
  viewer: z.object({
    zones: z.array(
      z.object({
        dnsAnalyticsAdaptiveGroups: z.array(
          z.object({
            count: z.number(),
            dimensions: z.object({
              queryName: z.string(),
              queryType: z.string(),
              responseCode: z.string(),
            }),
          }),
        ),
      }),
    ),
  }),
});

export const R2AnalyticsGqlDataSchema = z.object({
  viewer: z.object({
    accounts: z.array(
      z.object({
        r2OperationsAdaptiveGroups: z.array(
          z.object({
            dimensions: z.object({
              bucketName: z.string(),
              actionType: z.string(),
              actionStatus: z.string(),
            }),
            sum: z.object({
              requests: z.number(),
              responseBytes: z.number(),
            }),
          }),
        ),
        r2StorageAdaptiveGroups: z.array(
          z.object({
            dimensions: z.object({
              bucketName: z.string(),
            }),
            max: z.object({
              objectCount: z.number(),
              payloadSize: z.number(),
              metadataSize: z.number(),
              uploadCount: z.number(),
            }),
          }),
        ),
        r2BandwidthUsageAdaptiveGroups: z.array(
          z.object({
            dimensions: z.object({
              bucketName: z.string(),
            }),
            sum: z.object({
              bytesDownload: z.number(),
              bytesUpload: z.number(),
            }),
          }),
        ),
      }),
    ),
  }),
});
