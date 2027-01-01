import { resolveEnvironment } from "#src/configuration.ts";
import { PermanentImportError } from "#src/league/initial-history/errors.ts";
import { createScoutBackgroundActivities } from "#src/temporal/background-activities.ts";
import { runBackgroundJobByKind } from "#src/temporal/background-jobs.ts";
import { createScoutLakeActivities } from "#src/temporal/lake/lake-activities.ts";
import { createRealtimeActivities } from "#src/temporal/realtime-activities.ts";
import { temporalWorkRetired } from "#src/temporal/work-features.ts";
import { Context } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import {
  heartbeatWhile,
  NonSupportBackgroundJobInputSchema,
  probeQueue,
  scheduleReconciliationEnabled,
} from "./activity-runtime.ts";
import type { ScoutTemporalActivityGroups } from "./connected-runtime.ts";
async function drainScoutSupportJobs(): Promise<void> {
  const { collectUnsentExploreAttachments } =
    await import("#src/explore/attachments/cleanup.ts");
  const { drainExploreAttachmentDeletions } =
    await import("#src/explore/attachments/deletion-worker.ts");
  const { prisma } = await import("#src/database/index.ts");
  const { cancellationSignal } = Context.current();
  await collectUnsentExploreAttachments(prisma);
  await drainExploreAttachmentDeletions(prisma, cancellationSignal);
  if (resolveEnvironment() === "dev") {
    const { drainSupportJobs } = await import("#src/support/jobs.ts");
    await drainSupportJobs();
  }

  const { scoutLegacySupportFrozen } =
    await import("#src/support/sender-throttle.ts");
  if (!(await scoutLegacySupportFrozen(prisma))) return;
  const { drainConfiguredScoutReply } =
    await import("#src/support/approved-reply.ts");
  const { drainConfiguredScoutAttachments } =
    await import("#src/support/central-attachment-worker.ts");
  const { drainConfiguredScoutNotifications } =
    await import("#src/support/central-notification-worker.ts");
  // The fence keeps existing work in Support even when new intake is paused.
  await drainConfiguredScoutAttachments(cancellationSignal);
  await drainConfiguredScoutReply(cancellationSignal);
  await drainConfiguredScoutNotifications(cancellationSignal);
}

function createInteractiveActivities(): ScoutTemporalActivityGroups["interactive"] {
  return {
    probeQueue,
    runInteractive: async (input) => {
      const { runScoutInteractiveActivity } =
        await import("#src/temporal/interactive-activities.ts");
      return await runScoutInteractiveActivity(input);
    },
    persistInteractiveOutcome: async (input) => {
      const { persistScoutInteractiveOutcome } =
        await import("#src/temporal/interactive-activities.ts");
      return await persistScoutInteractiveOutcome(input);
    },
  };
}
function createBackgroundActivities(): ScoutTemporalActivityGroups["background"] {
  return {
    ...createScoutBackgroundActivities(),
    probeQueue,
    fetchInitialHistoryPage: async (input) => {
      return await heartbeatWhile(
        {
          puuid: input.puuid,
          cursor: input.cursor,
          phase: "processing-page",
        },
        async () => {
          try {
            const { processInitialHistoryWorkflowPage } =
              await import("#src/league/initial-history/workflow-page.ts");
            const result = await processInitialHistoryWorkflowPage(input);
            Context.current().heartbeat({
              puuid: input.puuid,
              cursor: result.nextCursor,
              persistedMatches: result.persistedMatches,
              phase: result.complete ? "complete" : result.nextAction,
            });
            return result;
          } catch (error) {
            if (error instanceof PermanentImportError) {
              throw ApplicationFailure.nonRetryable(error.message, error.name, {
                code: error.code,
              });
            }
            throw error;
          }
        },
      );
    },
    refreshStaleRanks: async (input) => {
      return await heartbeatWhile(
        { phase: "refreshing-ranks" },
        async (updateDetails) => {
          const { runRankRefreshActivity } =
            await import("#src/league/rank-refresh/rank-refresh-activity.ts");
          return await runRankRefreshActivity(input, (progress) => {
            updateDetails({ phase: "refreshing-ranks", ...progress });
          });
        },
      );
    },
    importExploreHistory: async (input) => {
      return await heartbeatWhile(
        {
          puuid: input.puuid,
          requestedMatches: input.requestedMatches,
          phase: "importing-explore-history",
        },
        async () => {
          const { importExploreRankedHistory } =
            await import("#src/league/explore-history/import.ts");
          return await importExploreRankedHistory(input);
        },
      );
    },
    importExploreTimelines: async (input) => {
      return await heartbeatWhile(
        {
          matchIds: input.matchIds,
          phase: "importing-explore-timelines",
        },
        async () => {
          const { importExploreTimelines } =
            await import("#src/league/explore-history/timelines.ts");
          return await importExploreTimelines(input);
        },
      );
    },
    reconcileIngestion: async () => {
      return await heartbeatWhile(
        { phase: "reconciling-ingestion" },
        async () => {
          const { runIngestionReconciliation } =
            await import("#src/league/tasks/recovery/ingestion-reconciliation.ts");
          await runIngestionReconciliation();
          const { prisma } = await import("#src/database/index.ts");
          const jobs = await prisma.initialMatchHistoryImport.findMany({
            where: {
              phase: { in: ["queued", "matches", "rank", "publish"] },
            },
            select: { puuid: true },
            orderBy: { requestedAt: "asc" },
            take: 100,
          });
          const interactiveRuns = await prisma.scoutInteractiveRun.findMany({
            where: {
              state: "PENDING",
              createdAt: { lte: new Date(Date.now() - 60_000) },
            },
            select: { id: true, kind: true },
            orderBy: { createdAt: "asc" },
            take: 100,
          });
          const parsedInteractiveRuns = interactiveRuns.map((run) => {
            if (run.kind !== "explore" && run.kind !== "report-ai") {
              throw ApplicationFailure.nonRetryable(
                `Unknown Scout interactive run kind ${run.kind}`,
                "InvalidInteractiveRunKind",
              );
            }
            const kind: "explore" | "report-ai" = run.kind;
            return { kind, databaseRunId: run.id };
          });
          return {
            initialHistoryPuuids: jobs.map((job) => job.puuid),
            interactiveRuns: parsedInteractiveRuns,
          };
        },
      );
    },
    refreshChampionMastery: async (input) => {
      await heartbeatWhile(
        { puuid: input.puuid, phase: "refreshing-champion-mastery" },
        async () => {
          const { refreshChampionMasterySnapshot } =
            await import("#src/league/champion-mastery/snapshots.ts");
          await refreshChampionMasterySnapshot({
            puuid: input.puuid,
            region: input.region,
          });
        },
      );
      Context.current().heartbeat({ puuid: input.puuid, phase: "complete" });
    },
    runBackgroundJob: async (input) => {
      if (temporalWorkRetired(input.kind)) return;
      if (input.kind === "support-inbox") {
        await heartbeatWhile(
          { kind: input.kind, phase: "running" },
          drainScoutSupportJobs,
        );
        return;
      }
      const nonSupportInput = NonSupportBackgroundJobInputSchema.parse(input);
      await heartbeatWhile({ kind: input.kind, phase: "running" }, () =>
        runBackgroundJobByKind(nonSupportInput),
      );
      Context.current().heartbeat({ kind: input.kind, phase: "complete" });
    },
    drainReportScheduleOutbox: async (input) => {
      if (!scheduleReconciliationEnabled()) {
        Context.current().heartbeat({
          phase: "skipped",
          reason: "schedule-reconciliation-disabled",
        });
        return { processed: 0, remaining: 0 };
      }
      const result = await heartbeatWhile(
        { phase: "reconciling-report-schedules" },
        async () => {
          const { syncSystemReports } =
            await import("#src/reports/system-reports.ts");
          const { unscopedPrisma } =
            await import("#src/database/tenancy/unscoped.ts");
          await syncSystemReports({ prisma: unscopedPrisma });
          Context.current().heartbeat({ phase: "draining-outbox" });
          const runtimeModule = await import("#src/temporal/runtime.ts");
          const supervisor = runtimeModule.currentScoutTemporalSupervisor();
          if (supervisor === undefined) {
            throw new Error(
              "Temporal supervisor is unavailable during reconciliation",
            );
          }
          const { drainReportScheduleOutbox } =
            await import("#src/reports/schedule/schedule-reconciler.ts");
          return await drainReportScheduleOutbox(
            supervisor.client(),
            input.stage,
          );
        },
      );
      Context.current().heartbeat({ phase: "complete", ...result });
      return result;
    },
    runReport: async (input) => {
      await heartbeatWhile(
        { reportId: input.reportId, phase: "running" },
        async () => {
          const { runScoutReportActivity } =
            await import("#src/temporal/report-activity.ts");
          await runScoutReportActivity(input);
        },
      );
      Context.current().heartbeat({
        reportId: input.reportId,
        phase: "complete",
      });
    },
    refreshDuelSeries: async (input) => {
      const { refreshDuelSeriesWorkflowState } =
        await import("#src/progression/duels/series-workflow-state.ts");
      return await refreshDuelSeriesWorkflowState(input);
    },
    markDuelSeriesOverdue: async (input) => {
      const { markDuelSeriesOverdue } =
        await import("#src/progression/duels/series-workflow-state.ts");
      await markDuelSeriesOverdue(input);
    },
    startCoachReview: async (input) => {
      const { startCoachReview } = await import("#src/coach/review.ts");
      const { coachReviewDependencies } =
        await import("#src/coach/review-runtime.ts");
      return await startCoachReview(coachReviewDependencies(), input);
    },
    reconcileCoachReviews: async () => {
      const { reconcileCoachReviewStarts } =
        await import("#src/coach/review-runtime.ts");
      await reconcileCoachReviewStarts();
    },
    settleCoachReview: async (input) => {
      const { settleCoachReview } = await import("#src/coach/review.ts");
      const { coachReviewDependencies } =
        await import("#src/coach/review-runtime.ts");
      return await settleCoachReview(coachReviewDependencies(), input);
    },
  };
}
function createLakeActivities(): ScoutTemporalActivityGroups["lake"] {
  return {
    ...createScoutLakeActivities(),
    probeQueue,
    runReportLakeJob: async (input) => {
      await heartbeatWhile({ kind: input.kind, phase: "running" }, async () => {
        const { runReportLakeJob } =
          await import("#src/report-lake/compactor.ts");
        const options = {
          abortSignal: Context.current().cancellationSignal,
          onProgress: (progress: {
            phase: string;
            table?: string;
            files?: number;
            rows?: number;
            skipped?: number;
          }) => {
            Context.current().heartbeat({ kind: input.kind, ...progress });
          },
        };
        await runReportLakeJob(input.kind, options);
      });
      Context.current().heartbeat({ kind: input.kind, phase: "complete" });
    },
    runPersonalStoreJob: async ({ kind }) => {
      // This signal also ends at the Activity's time limit, so a job that is
      // given up on stops before its retry starts.
      await heartbeatWhile(
        { kind, phase: "personal-store" },
        async (_update, signal) => {
          const { runPersonalStoreJob } =
            await import("#src/report-lake/personal/personal-store-job.ts");
          await runPersonalStoreJob(kind, signal);
        },
      );
    },
    runHallBaseline: async (input) => {
      await heartbeatWhile(
        {
          guildId: input.guildId,
          revision: input.revision,
          phase: "building-hall-baseline",
        },
        async () => {
          const { runHallBaseline } =
            await import("#src/progression/hall/baseline.ts");
          await runHallBaseline(input);
        },
      );
    },
    recomputeChallengeRun: async (input) => {
      return await heartbeatWhile(
        {
          runId: input.runId,
          revision: input.revision,
          phase: "evaluating-challenge-run",
        },
        async () => {
          const { recomputeChallengeRun } =
            await import("#src/progression/challenges/recompute.ts");
          return await recomputeChallengeRun(input);
        },
      );
    },
    markChallengeRunRecomputeFailure: async (input) => {
      const { markChallengeRunRecomputeFailure } =
        await import("#src/progression/challenges/recompute.ts");
      await markChallengeRunRecomputeFailure(input);
    },
  };
}
function createCrawlActivities(): ScoutTemporalActivityGroups["crawl"] {
  return {
    runParticipantCrawl: async () => {
      const { runParticipantCrawlActivity } =
        await import("#src/league/crawl/crawl-activity.ts");
      return await heartbeatWhile({ phase: "crawling-participants" }, () =>
        runParticipantCrawlActivity(() => {
          Context.current().heartbeat({ phase: "crawling-participants" });
        }),
      );
    },
    pruneCrawlFrontier: async () => {
      const { runCrawlFrontierPruneActivity } =
        await import("#src/league/crawl/crawl-frontier-prune-activity.ts");
      return await runCrawlFrontierPruneActivity();
    },
  };
}
export function createScoutTemporalActivityGroups(): ScoutTemporalActivityGroups {
  return {
    gateway: { probeQueue },
    realtime: createRealtimeActivities(),
    interactive: createInteractiveActivities(),
    background: createBackgroundActivities(),
    lake: createLakeActivities(),
    crawl: createCrawlActivities(),
  };
}
