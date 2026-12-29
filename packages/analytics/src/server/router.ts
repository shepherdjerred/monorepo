import { AnalyticsFacetSchema } from "@shepherdjerred/ops-model/facets.ts";
import {
  createConsoleTRPC,
  type ConsoleTRPCContext,
} from "@shepherdjerred/console-server";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import { validateReadOnlySql } from "#domain/sql-guard.ts";
import type { AnalyticsMetrics } from "#infrastructure/metrics.ts";
import type { AnalyticsRepository } from "#infrastructure/repository.ts";
import {
  AiReferralsInputSchema,
  AiReferralsOutputSchema,
  FrictionInputSchema,
  FrictionOutputSchema,
  FunnelInputSchema,
  FunnelOutputSchema,
  LiveEventsInputSchema,
  LiveEventsOutputSchema,
  OpsFacetInputSchema,
  OverviewInputSchema,
  OverviewOutputSchema,
  RetentionInputSchema,
  RetentionOutputSchema,
  SchemaInputSchema,
  SchemaOutputSchema,
  SessionTimelineInputSchema,
  SessionTimelineOutputSchema,
  SitesOutputSchema,
  SqlQueryInputSchema,
  SqlQueryOutputSchema,
  TrendsInputSchema,
  TrendsOutputSchema,
} from "#shared/contract.ts";
import {
  PinterestAttributionInputSchema,
  PinterestAttributionOutputSchema,
} from "#shared/ingest-contract.ts";
import {
  BUILTIN_DASHBOARDS,
  DashboardInputSchema,
  DashboardOutputSchema,
  DashboardSummarySchema,
} from "#shared/dashboards.ts";

export type AnalyticsTRPCContext = ConsoleTRPCContext & {
  readonly repo: AnalyticsRepository;
  readonly metrics: AnalyticsMetrics;
  readonly sqlExplorerEnabled: () => Promise<boolean>;
  readonly consoleCaptureEnabled: () => Promise<boolean>;
};

const { router, publicProcedure } = createConsoleTRPC<AnalyticsTRPCContext>();

async function timed<T>(
  metrics: AnalyticsMetrics,
  procedure: string,
  operation: () => Promise<T>,
): Promise<T> {
  const started = performance.now();
  try {
    return await operation();
  } finally {
    metrics.queryDurationSeconds.observe(
      { procedure },
      (performance.now() - started) / 1000,
    );
  }
}

export const appRouter = router({
  overview: publicProcedure
    .input(OverviewInputSchema.optional())
    .output(OverviewOutputSchema)
    .query(async ({ ctx, input }) =>
      timed(ctx.metrics, "overview", () =>
        ctx.repo.getOverview(input ?? { days: 7, stage: "prod" }),
      ),
    ),

  opsFacet: publicProcedure
    .input(OpsFacetInputSchema)
    .output(AnalyticsFacetSchema)
    .query(async ({ ctx, input }) =>
      timed(ctx.metrics, "opsFacet", () => ctx.repo.getOpsFacet(input)),
    ),

  trends: publicProcedure
    .input(TrendsInputSchema)
    .output(TrendsOutputSchema)
    .query(async ({ ctx, input }) =>
      timed(ctx.metrics, "trends", () => ctx.repo.getTrends(input)),
    ),

  funnel: publicProcedure
    .input(FunnelInputSchema)
    .output(FunnelOutputSchema)
    .query(async ({ ctx, input }) =>
      timed(ctx.metrics, "funnel", () => ctx.repo.getFunnel(input)),
    ),

  retention: publicProcedure
    .input(RetentionInputSchema)
    .output(RetentionOutputSchema)
    .query(async ({ ctx, input }) =>
      timed(ctx.metrics, "retention", () => ctx.repo.getRetention(input)),
    ),

  dashboardList: publicProcedure
    .output(z.array(DashboardSummarySchema))
    .query(() => [...BUILTIN_DASHBOARDS]),

  dashboard: publicProcedure
    .input(DashboardInputSchema)
    .output(DashboardOutputSchema)
    .query(async ({ ctx, input }) =>
      timed(ctx.metrics, "dashboard", async () => {
        const dashboard = await ctx.repo.getDashboard(input);
        return input.id === "console-latency" &&
          !(await ctx.consoleCaptureEnabled())
          ? {
              ...dashboard,
              notice:
                "Collection is turned off (analytics-console-capture-enabled), so new views and calls are missing.",
            }
          : dashboard;
      }),
    ),

  friction: publicProcedure
    .input(FrictionInputSchema.optional())
    .output(FrictionOutputSchema)
    .query(async ({ ctx, input }) =>
      timed(ctx.metrics, "friction", () =>
        ctx.repo.getFriction(input ?? { days: 7, stage: "prod", limit: 50 }),
      ),
    ),

  sessionTimeline: publicProcedure
    .input(SessionTimelineInputSchema)
    .output(SessionTimelineOutputSchema.nullable())
    .query(async ({ ctx, input }) =>
      timed(ctx.metrics, "sessionTimeline", () =>
        ctx.repo.getSessionTimeline(input),
      ),
    ),

  liveEvents: publicProcedure
    .input(LiveEventsInputSchema.optional())
    .output(LiveEventsOutputSchema)
    .query(async ({ ctx, input }) =>
      timed(ctx.metrics, "liveEvents", () =>
        ctx.repo.getLiveEvents(input ?? { stage: "prod", limit: 50 }),
      ),
    ),

  schema: publicProcedure
    .input(SchemaInputSchema.optional())
    .output(SchemaOutputSchema)
    .query(async ({ ctx, input }) =>
      timed(ctx.metrics, "schema", () =>
        ctx.repo.getSchema(input ?? { days: 30, stage: "prod" }),
      ),
    ),

  sql: publicProcedure
    .input(SqlQueryInputSchema)
    .output(SqlQueryOutputSchema)
    .mutation(async ({ ctx, input }) =>
      timed(ctx.metrics, "sql", async () => {
        if (!(await ctx.sqlExplorerEnabled())) {
          ctx.metrics.sqlQueriesTotal.inc({ status: "disabled" });
          throw new TRPCError({
            code: "FORBIDDEN",
            message: "SQL explorer is currently disabled.",
          });
        }
        const guard = validateReadOnlySql(input.query);
        if (!guard.ok) {
          ctx.metrics.sqlQueriesTotal.inc({ status: "rejected" });
          throw new TRPCError({
            code: "BAD_REQUEST",
            message: guard.error,
          });
        }
        try {
          const result = await ctx.repo.executeReadOnlySql(input);
          ctx.metrics.sqlQueriesTotal.inc({ status: "ok" });
          return result;
        } catch (error) {
          ctx.metrics.sqlQueriesTotal.inc({ status: "error" });
          const message =
            error instanceof Error ? error.message : "SQL query failed";
          if (message.toLowerCase().includes("permission denied")) {
            throw new TRPCError({
              code: "FORBIDDEN",
              message,
              cause: error,
            });
          }
          throw new TRPCError({
            code: "BAD_REQUEST",
            message,
            cause: error,
          });
        }
      }),
    ),

  pinterestAttribution: publicProcedure
    .input(PinterestAttributionInputSchema.optional())
    .output(PinterestAttributionOutputSchema)
    .query(async ({ ctx, input }) =>
      timed(ctx.metrics, "pinterestAttribution", () =>
        ctx.repo.getPinterestAttribution(input ?? { days: 30 }),
      ),
    ),

  aiReferrals: publicProcedure
    .input(AiReferralsInputSchema.optional())
    .output(AiReferralsOutputSchema)
    .query(async ({ ctx, input }) =>
      timed(ctx.metrics, "aiReferrals", () =>
        ctx.repo.getAiReferrals(
          input ?? { days: 30, stage: "prod", limit: 20 },
        ),
      ),
    ),

  sites: publicProcedure.output(SitesOutputSchema).query(async ({ ctx }) =>
    timed(ctx.metrics, "sites", async () => ({
      sites: await ctx.repo.listSites(),
    })),
  ),
});

export type AnalyticsRouter = typeof appRouter;
