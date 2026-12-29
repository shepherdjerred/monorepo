import {
  HubFederatedSearchResponseSchema,
  HubRailStatusResponseSchema,
} from "@shepherdjerred/console-client/hub-search";
import {
  CiDashboardResponseSchema,
  CiDashboardSampleSchema,
  CiTimingHistorySchema,
} from "@shepherdjerred/ops-model/ci-dashboard.ts";
import {
  DigestKindSchema,
  DigestRunResponseSchema,
} from "@shepherdjerred/ops-model/digest.ts";
import { FacetKeySchema } from "@shepherdjerred/ops-model/facets.ts";
import {
  PromotionHistoryResponseSchema,
  PromotionOverviewSchema,
} from "@shepherdjerred/ops-model/promotion/model.ts";
import { RedditOutreachPostPageSchema } from "@shepherdjerred/ops-model/promotion/reddit-outreach.ts";
import { ReportRunIngestBatchSchema } from "@shepherdjerred/ops-model/reports/report-ingest.ts";
import {
  OpsIngestSchema,
  SnapshotResponseSchema,
} from "@shepherdjerred/ops-model/snapshot.ts";
import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { changeStream } from "#server/change-bus";
import { SearchQuerySchema } from "#server/search-routes";
import {
  bearerProcedure,
  opsIngestProcedure,
  publicProcedure,
  reportIngestProcedure,
  requireCiDashboard,
  t,
  translate,
} from "#server/trpc-base";
import {
  InvestigateLogsInputSchema,
  InvestigateLogsResponseSchema,
  InvestigateMetricsInputSchema,
  InvestigateMetricsResponseSchema,
  InvestigateTraceDetailInputSchema,
  InvestigateTraceDetailResponseSchema,
  InvestigateTracesInputSchema,
  InvestigateTracesResponseSchema,
} from "#shared/investigate-schema";
import {
  ChangeListInputSchema,
  ChangeListResponseSchema,
  CursorInputSchema,
  CursorResponseSchema,
  DigestReportSchema,
  OpsFacetsResponseSchema,
  OpsIngestResultSchema,
  OpsSnapshotInputSchema,
  RenovateViewSchema,
  SeriesInputSchema,
  SeriesResponseSchema,
  ServiceDetailSchema,
} from "#shared/ops-schema";
import {
  PromotionHistoryInputSchema,
  PromotionNewsDraftInputSchema,
  PromotionNewsReviewInputSchema,
  PromotionRedditPostsInputSchema,
} from "#shared/promotion-schema";
import {
  DigestRunDetailSchema,
  IncidentMailDetailSchema,
  ReportRunDetailSchema,
  ReportRunIngestResponseSchema,
  ReportsFeedQuerySchema,
  ReportsFeedResponseSchema,
  ReportsOverviewResponseSchema,
} from "#shared/reports-schema";
import {
  AlertDetailInputSchema,
  AlertDetailSchema,
  AlertListInputSchema,
  AlertListResponseSchema,
  EventListInputSchema,
  EventListResponseSchema,
  PreviewInputSchema,
  PreviewsSchema,
  RetentionPurgeResultSchema,
  SummaryInputSchema,
  SummarySchema,
  SystemStatusSchema,
} from "#shared/schema";

export const appRouter = t.router({
  summary: t.router({
    get: publicProcedure
      .input(SummaryInputSchema.optional())
      .output(SummarySchema)
      .query(({ ctx, input }) => ctx.service.summary(input)),
  }),
  alerts: t.router({
    list: publicProcedure
      .input(AlertListInputSchema)
      .output(AlertListResponseSchema)
      .query(({ ctx, input }) => ctx.service.listAlerts(input)),
    byId: publicProcedure
      .input(AlertDetailInputSchema)
      .output(AlertDetailSchema)
      .query(async ({ ctx, input }) => {
        const alert = await ctx.service.getAlert(input);
        if (alert === null)
          throw new TRPCError({
            code: "NOT_FOUND",
            message: "Alert not found",
          });
        return alert;
      }),
  }),
  events: t.router({
    list: publicProcedure
      .input(EventListInputSchema)
      .output(EventListResponseSchema)
      .query(({ ctx, input }) => ctx.service.listEvents(input)),
    live: publicProcedure.subscription(({ ctx, signal }) =>
      changeStream(ctx.changes, signal),
    ),
  }),
  previews: t.router({
    get: publicProcedure
      .input(PreviewInputSchema)
      .output(PreviewsSchema)
      .query(({ ctx, input }) => translate(() => ctx.service.previews(input))),
  }),
  system: t.router({
    status: publicProcedure
      .output(SystemStatusSchema)
      .query(({ ctx }) => ctx.service.systemStatus()),
  }),
  changes: publicProcedure.subscription(({ ctx, signal }) =>
    changeStream(ctx.changes, signal),
  ),
  retention: t.router({
    purge: bearerProcedure
      .output(RetentionPurgeResultSchema)
      .mutation(async ({ ctx }) => {
        const purged = await ctx.service.purgeExpiredRecords();
        if (purged.webhookDeliveries > 0 || purged.snapshotRuns > 0) {
          ctx.changes.publish("retention");
        }
        return purged;
      }),
  }),
  ops: t.router({
    snapshot: publicProcedure
      .input(OpsSnapshotInputSchema.optional())
      .output(SnapshotResponseSchema)
      .query(({ ctx, input }) =>
        translate(() =>
          ctx.ops.snapshot(input?.consumer, input?.includeExperiments === true),
        ),
      ),
    facets: publicProcedure
      .output(OpsFacetsResponseSchema)
      .query(({ ctx }) => translate(() => ctx.ops.facets())),
    facet: publicProcedure
      .input(z.object({ key: FacetKeySchema }))
      .query(({ ctx, input }) => translate(() => ctx.ops.facet(input.key))),
    hubGraphs: publicProcedure
      .output(z.boolean())
      .query(({ ctx }) => ctx.hubGraphsEnabled()),
    renovateView: publicProcedure
      .output(RenovateViewSchema)
      .query(async ({ ctx }) => ({
        grouped: await ctx.renovateGroupingEnabled(),
      })),
    changes: publicProcedure
      .input(ChangeListInputSchema.optional())
      .output(ChangeListResponseSchema)
      .query(async ({ ctx, input }) =>
        translate(async () => ({
          items: await ctx.ops.changes(
            ChangeListInputSchema.parse(input ?? {}),
          ),
        })),
      ),
    serviceDetail: publicProcedure
      .input(z.object({ id: z.string().min(1) }))
      .output(ServiceDetailSchema)
      .query(({ ctx, input }) =>
        translate(() => ctx.ops.serviceDetail(input.id)),
      ),
    series: publicProcedure
      .input(SeriesInputSchema)
      .output(SeriesResponseSchema)
      .query(({ ctx, input, signal }) =>
        translate(() => ctx.ops.series(input, signal)),
      ),
    review: publicProcedure
      .input(z.object({ kind: DigestKindSchema.default("weekly") }).optional())
      .output(DigestReportSchema)
      .query(({ ctx, input }) =>
        translate(() => ctx.digests.report(input?.kind ?? "weekly")),
      ),
    putCursor: publicProcedure
      .input(CursorInputSchema)
      .output(CursorResponseSchema)
      .mutation(({ ctx, input }) => translate(() => ctx.ops.putCursor(input))),
    ingestSnapshot: opsIngestProcedure
      .input(OpsIngestSchema)
      .output(OpsIngestResultSchema)
      .mutation(async ({ ctx, input }) => {
        const result = await ctx.ops.ingestParsed(input);
        ctx.metrics.increment("alert_dashboard_ops_ingest_total", {
          result: "accepted",
        });
        ctx.changes.publish("ops");
        return result;
      }),
    triggerDigest: bearerProcedure
      .input(z.object({ kind: DigestKindSchema }))
      .output(DigestRunResponseSchema)
      .mutation(async ({ ctx, input }) =>
        translate(async () => {
          try {
            const result = await ctx.digests.run(input.kind);
            ctx.metrics.increment("alert_dashboard_ops_digest_total", {
              kind: input.kind,
              result: result.duplicate ? "duplicate" : result.status,
            });
            return result;
          } catch (error) {
            ctx.metrics.increment("alert_dashboard_ops_digest_total", {
              kind: input.kind,
              result: "error",
            });
            throw error;
          }
        }),
      ),
  }),
  ci: t.router({
    get: publicProcedure
      .output(CiDashboardResponseSchema)
      .query(({ ctx }) => requireCiDashboard(ctx).get()),
    ingestSample: bearerProcedure
      .input(CiDashboardSampleSchema)
      .output(z.object({ stored: z.boolean() }))
      .mutation(({ ctx, input }) =>
        requireCiDashboard(ctx).ingestSample(input),
      ),
    getTimings: bearerProcedure
      .output(CiTimingHistorySchema.nullable())
      .query(({ ctx }) => requireCiDashboard(ctx).getTimings()),
    storeTimings: bearerProcedure
      .input(CiTimingHistorySchema)
      .output(z.object({ stored: z.boolean() }))
      .mutation(({ ctx, input }) =>
        requireCiDashboard(ctx).storeTimings(input),
      ),
  }),
  reports: t.router({
    overview: publicProcedure
      .output(ReportsOverviewResponseSchema)
      .query(({ ctx }) => ctx.reports.overview()),
    feed: publicProcedure
      .input(ReportsFeedQuerySchema.optional())
      .output(ReportsFeedResponseSchema)
      .query(({ ctx, input }) => ctx.reports.feed(input ?? {})),
    runById: publicProcedure
      .input(z.object({ id: z.string().min(1).max(256) }))
      .output(ReportRunDetailSchema)
      .query(async ({ ctx, input }) => {
        const detail = await ctx.reports.runDetail(input.id);
        if (detail === null) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Not found" });
        }
        return detail;
      }),
    digestByPeriod: publicProcedure
      .input(
        z.object({
          kind: DigestKindSchema,
          periodKey: z.string().min(1).max(64),
        }),
      )
      .output(DigestRunDetailSchema)
      .query(async ({ ctx, input }) => {
        const detail = await ctx.reports.digestDetail(
          input.kind,
          input.periodKey,
        );
        if (detail === null) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Not found" });
        }
        return detail;
      }),
    incidentById: publicProcedure
      .input(z.object({ id: z.string().min(1).max(128) }))
      .output(IncidentMailDetailSchema)
      .query(async ({ ctx, input }) => {
        const detail = await ctx.reports.incidentDetail(input.id);
        if (detail === null) {
          throw new TRPCError({ code: "NOT_FOUND", message: "Not found" });
        }
        return detail;
      }),
    ingestRuns: reportIngestProcedure
      .input(ReportRunIngestBatchSchema)
      .output(ReportRunIngestResponseSchema)
      .mutation(async ({ ctx, input }) => {
        const result = await ctx.reports.ingestBatch(input);
        ctx.metrics.increment("alert_dashboard_report_ingest_total", {
          result: "accepted",
        });
        ctx.changes.publish("reports");
        return result;
      }),
  }),
  investigate: t.router({
    metrics: publicProcedure
      .input(InvestigateMetricsInputSchema)
      .output(InvestigateMetricsResponseSchema)
      .query(({ ctx, input, signal }) =>
        translate(() => ctx.investigate.metrics(input, ctx.request, signal)),
      ),
    logs: publicProcedure
      .input(InvestigateLogsInputSchema)
      .output(InvestigateLogsResponseSchema)
      .query(({ ctx, input, signal }) =>
        translate(() => ctx.investigate.logs(input, ctx.request, signal)),
      ),
    traces: publicProcedure
      .input(InvestigateTracesInputSchema)
      .output(InvestigateTracesResponseSchema)
      .query(({ ctx, input, signal }) =>
        translate(() => ctx.investigate.traces(input, ctx.request, signal)),
      ),
    traceById: publicProcedure
      .input(InvestigateTraceDetailInputSchema)
      .output(InvestigateTraceDetailResponseSchema)
      .query(({ ctx, input, signal }) =>
        translate(() =>
          ctx.investigate.traceById(input.traceId, ctx.request, signal),
        ),
      ),
  }),
  promotion: t.router({
    overview: publicProcedure
      .output(PromotionOverviewSchema)
      .query(({ ctx, signal }) =>
        translate(() => ctx.promotion.overview(signal)),
      ),
    history: publicProcedure
      .input(PromotionHistoryInputSchema.optional())
      .output(PromotionHistoryResponseSchema)
      .query(({ ctx, input, signal }) =>
        translate(() => ctx.promotion.history(input ?? {}, signal)),
      ),
    redditPosts: publicProcedure
      .input(PromotionRedditPostsInputSchema)
      .output(RedditOutreachPostPageSchema)
      .query(({ ctx, input, signal }) =>
        translate(() => ctx.promotion.redditPosts(input, signal)),
      ),
    newsDraft: publicProcedure
      .input(PromotionNewsDraftInputSchema)
      .query(({ ctx, input, signal }) =>
        translate(() =>
          ctx.promotion.newsDraft(input.date, ctx.request, signal),
        ),
      ),
    newsReview: publicProcedure
      .input(PromotionNewsReviewInputSchema)
      .mutation(({ ctx, input, signal }) =>
        translate(() => ctx.promotion.newsReview(input, ctx.request, signal)),
      ),
  }),
  search: t.router({
    query: publicProcedure
      .input(SearchQuerySchema)
      .output(HubFederatedSearchResponseSchema)
      .query(({ ctx, input, signal }) =>
        ctx.search.search(input, ctx.request, signal ?? ctx.request.signal),
      ),
    railStatus: publicProcedure
      .output(HubRailStatusResponseSchema)
      .query(({ ctx }) => ctx.search.railStatus()),
  }),
});

export type AppRouter = typeof appRouter;
