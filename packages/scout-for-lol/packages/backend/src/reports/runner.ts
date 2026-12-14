import {
  DiscordChannelIdSchema,
  DiscordGuildIdSchema,
  type Report,
  type ReportOutputFormat,
  type ReportRunTrigger,
} from "@scout-for-lol/data";

// The `output_format` metric label is the parsed RENDER kind, or `UNKNOWN` when
// the stored query failed to parse before the kind could be derived.
type ReportMetricLabel = ReportOutputFormat | "UNKNOWN";
import type { ExtendedPrismaClient } from "#src/database/index.ts";
import {
  scheduledReportRowsTotal,
  scheduledReportRunDurationSeconds,
  scheduledReportsDurationMs,
  scheduledReportsFailedTotal,
  scheduledReportsRowsReturnedTotal,
  scheduledReportsRowsScannedTotal,
  scheduledReportsRunTotal,
  scheduledReportRunsTotal,
  scheduledReportRowsReturnedTotal,
  scheduledReportRowsScannedTotal,
  scoutScheduledReportLastSuccessTimestamp,
} from "#src/metrics/reports/report-runs.ts";
import { executeReportQuery } from "#src/reports/query/query-engine.ts";
import { guildScope } from "#src/reports/duckdb/scope.ts";
import {
  renderReportOutput,
  type RenderedReportOutput,
} from "#src/reports/output.ts";
import { loadPlayerDiscordIds } from "#src/reports/alias-mentions.ts";
import { splitMessageIntoChunks } from "#src/discord/utils/message.ts";
import {
  saveReportRunImage,
  saveReportRunVisualization,
} from "#src/storage/s3-report-run.ts";
import {
  mintProductAnnouncement,
  reportRunAnnouncementId,
  type FrozenAnnouncementArtifact,
} from "#src/temporal/notification/product/announcement.ts";
import { freezeAnnouncementArtifact } from "#src/temporal/notification/product/artifacts.ts";

const REPORT_DELIVERY_FRESHNESS_MS = 24 * 60 * 60 * 1000;

export type ReportRunResult = {
  runId: number;
  output: RenderedReportOutput;
  rowsReturned: number;
  rowsScanned: number;
};

type RunReportParams = {
  prisma: ExtendedPrismaClient;
  report: Report;
  trigger: ReportRunTrigger;
  now?: Date;
  runId?: number;
  deliveryRequested?: boolean;
};

export async function runReport(
  params: RunReportParams,
): Promise<ReportRunResult> {
  const trigger = params.trigger;
  const requestedStartAt = params.now ?? new Date();
  // Duration measures real elapsed wall time. `startedAt` may be an injected
  // logical clock (the scheduled tick, or a pinned test date), and Postgres
  // INTEGER rejects the multi-billion-ms "duration" that (real now − logical
  // start) produces — SQLite silently stored it.
  const wallStartMs = Date.now();
  // Record the run row up front so any failure — including a malformed stored
  // query whose RENDER clause won't parse — is captured as a FAILED run rather
  // than thrown before the run is ever recorded. The `output_format` metric
  // label is only known once the query parses; until then it stays UNKNOWN.
  const run =
    params.runId === undefined
      ? await params.prisma.reportRun.create({
          data: {
            reportId: params.report.id,
            serverId: params.report.serverId,
            deliveryChannelId: params.report.channelId,
            deliveryServerId: params.report.serverId,
            trigger,
            status: "RUNNING",
            startedAt: requestedStartAt,
            querySnapshot: params.report.queryText,
          },
        })
      : await params.prisma.reportRun.findUniqueOrThrow({
          where: { id: params.runId },
        });
  if (
    run.reportId !== params.report.id ||
    run.trigger !== trigger ||
    run.status !== "RUNNING"
  ) {
    throw new Error(
      `Report run ${run.id.toString()} does not match the requested execution`,
    );
  }
  const startedAt = run.startedAt;
  let renderKind: ReportMetricLabel = "UNKNOWN";

  try {
    // executeReportQuery parses the query itself and records the query-run
    // metric — with an honest `source="unknown"` even on a parse failure. Its
    // onPlan callback fires after parsing but before execution, preserving the
    // render kind for execution failures without separately pre-parsing and
    // excluding malformed stored queries from the query error-rate metric.
    const result = await executeReportQuery({
      prisma: params.prisma,
      scope: guildScope(params.report.serverId),
      queryText: params.report.queryText,
      sourceCompetitionId: params.report.sourceCompetitionId,
      now: startedAt,
      onPlan: (plan) => {
        renderKind = plan.render.kind;
      },
    });
    const playerDiscordIds = await loadPlayerDiscordIds(
      params.prisma,
      params.report.serverId,
    );
    const output = await renderReportOutput({
      title: params.report.title,
      result,
      startedAt,
      playerDiscordIds,
    });
    const completedAt = new Date();
    const durationMs = Date.now() - wallStartMs;

    // Archive the rendered output so the web "view posted reports" history is
    // faithful. The PNG remains best-effort, while a configured visualization
    // archive is required so a successful run remains reproducible.
    const imageS3Key =
      output.image === null
        ? null
        : await saveReportRunImage(params.report.id, run.id, output.image.data);
    if (result.visualization === undefined) {
      throw new Error(
        "Successful report execution is missing its visualization snapshot.",
      );
    }
    const visualizationArtifact = await saveReportRunVisualization(
      params.report.id,
      run.id,
      result.visualization,
    );
    const deliveryPrep = await prepareDeliveryArtifact(
      params.deliveryRequested,
      output.image,
    );

    await params.prisma.$transaction(async (tx) => {
      await tx.reportRun.update({
        where: { id: run.id },
        data: {
          status: "SUCCESS",
          completedAt,
          durationMs,
          rowsReturned: result.rows.length,
          rowsScanned: result.rowsScanned,
          renderedContent: output.content,
          imageS3Key,
          imageByteSize: output.image?.data.length ?? null,
          visualizationS3Key: visualizationArtifact?.key ?? null,
          visualizationByteSize: visualizationArtifact?.size ?? null,
          deliveryState: deliveryPrep.deliveryState,
          deliveryError: deliveryPrep.deliveryError,
          deliveredAt: null,
        },
      });
      await tx.report.update({
        where: { id: params.report.id },
        data: {
          lastRunStatus: "SUCCESS",
          lastRunError: null,
          ...(trigger === "SCHEDULED" ? { lastScheduledRunAt: startedAt } : {}),
          updatedTime: completedAt,
        },
      });
      if (deliveryPrep.deliveryState === "PENDING") {
        const chunks = splitMessageIntoChunks(output.content);
        const primaryContent = chunks[0] ?? "";
        const additionalMessages = chunks.slice(1);
        await mintProductAnnouncement(tx, {
          announcementId: reportRunAnnouncementId(run.id),
          guildId: DiscordGuildIdSchema.parse(
            run.deliveryServerId ?? params.report.serverId,
          ),
          target: {
            kind: "channel",
            channelId: DiscordChannelIdSchema.parse(
              run.deliveryChannelId ?? params.report.channelId,
            ),
          },
          message: { content: primaryContent },
          ...(additionalMessages.length > 0 ? { additionalMessages } : {}),
          ...(deliveryPrep.frozenArtifact === null
            ? {}
            : { artifacts: [deliveryPrep.frozenArtifact] }),
          effect: {
            kind: "report-run",
            reportId: params.report.id,
            reportRunId: run.id,
          },
          occurredAt: completedAt,
          freshnessDeadline: new Date(
            completedAt.getTime() + REPORT_DELIVERY_FRESHNESS_MS,
          ),
        });
      }
    });
    recordReportMetrics({
      report: params.report,
      outputFormat: renderKind,
      trigger,
      status: "SUCCESS",
      durationMs,
      rowsReturned: result.rows.length,
      rowsScanned: result.rowsScanned,
      startedAt,
    });

    return {
      runId: run.id,
      output,
      rowsReturned: result.rows.length,
      rowsScanned: result.rowsScanned,
    };
  } catch (error) {
    const completedAt = new Date();
    const errorMessage = error instanceof Error ? error.message : String(error);
    await params.prisma.reportRun.update({
      where: { id: run.id },
      data: {
        status: "FAILED",
        completedAt,
        durationMs: Date.now() - wallStartMs,
        errorMessage,
      },
    });
    await params.prisma.report.update({
      where: { id: params.report.id },
      data: {
        lastRunStatus: "FAILED",
        lastRunError: errorMessage,
        ...(trigger === "SCHEDULED" ? { lastScheduledRunAt: startedAt } : {}),
        updatedTime: completedAt,
      },
    });
    recordReportMetrics({
      report: params.report,
      outputFormat: renderKind,
      trigger,
      status: "FAILED",
      durationMs: Date.now() - wallStartMs,
      rowsReturned: 0,
      rowsScanned: 0,
      startedAt,
    });
    throw error;
  }
}

async function prepareDeliveryArtifact(
  deliveryRequested: boolean | undefined,
  image: RenderedReportOutput["image"],
): Promise<{
  deliveryState: "NOT_REQUESTED" | "PENDING" | "FAILED";
  deliveryError: string | null;
  frozenArtifact: FrozenAnnouncementArtifact | null;
}> {
  if (deliveryRequested !== true) {
    return {
      deliveryState: "NOT_REQUESTED",
      deliveryError: null,
      frozenArtifact: null,
    };
  }
  if (image === null) {
    return {
      deliveryState: "PENDING",
      deliveryError: null,
      frozenArtifact: null,
    };
  }
  try {
    const frozenArtifact = await freezeAnnouncementArtifact(
      image.data,
      image.filename,
    );
    return { deliveryState: "PENDING", deliveryError: null, frozenArtifact };
  } catch (error) {
    return {
      deliveryState: "FAILED",
      deliveryError: error instanceof Error ? error.message : String(error),
      frozenArtifact: null,
    };
  }
}

function recordReportMetrics(params: {
  report: Report;
  outputFormat: ReportMetricLabel;
  trigger: ReportRunTrigger;
  status: "SUCCESS" | "FAILED";
  durationMs: number;
  rowsReturned: number;
  rowsScanned: number;
  startedAt: Date;
}): void {
  const labels = {
    status: params.status,
    trigger: params.trigger,
    output_format: params.outputFormat,
    system_source: params.report.systemSource ?? "USER",
  };
  scheduledReportRunsTotal.inc(labels);
  scheduledReportsRunTotal.inc(labels);
  scheduledReportRunDurationSeconds.observe(labels, params.durationMs / 1000);
  scheduledReportsDurationMs.observe(labels, params.durationMs);
  if (params.status === "FAILED") {
    scheduledReportsFailedTotal.inc({
      trigger: params.trigger,
      output_format: params.outputFormat,
      system_source: params.report.systemSource ?? "USER",
    });
  }
  // Drive the staleness alert: only SCHEDULED-trigger SUCCESS counts. A
  // user's MANUAL /run must NOT silence the alert, because the bug we
  // care about is "the dispatcher never fires the schedule" — a manual
  // run wouldn't clear that.
  if (params.status === "SUCCESS" && params.trigger === "SCHEDULED") {
    scoutScheduledReportLastSuccessTimestamp.set(
      {
        report_id: params.report.id.toString(),
        system_source: params.report.systemSource ?? "USER",
        title: params.report.title,
      },
      params.startedAt.getTime() / 1000,
    );
  }
  scheduledReportRowsReturnedTotal.inc(
    {
      trigger: params.trigger,
      output_format: params.outputFormat,
      system_source: params.report.systemSource ?? "USER",
    },
    params.rowsReturned,
  );
  scheduledReportsRowsReturnedTotal.inc(
    {
      trigger: params.trigger,
      output_format: params.outputFormat,
      system_source: params.report.systemSource ?? "USER",
    },
    params.rowsReturned,
  );
  scheduledReportRowsTotal.inc(
    {
      trigger: params.trigger,
      output_format: params.outputFormat,
      system_source: params.report.systemSource ?? "USER",
    },
    params.rowsReturned,
  );
  scheduledReportRowsScannedTotal.inc(
    {
      trigger: params.trigger,
      output_format: params.outputFormat,
      system_source: params.report.systemSource ?? "USER",
    },
    params.rowsScanned,
  );
  scheduledReportsRowsScannedTotal.inc(
    {
      trigger: params.trigger,
      output_format: params.outputFormat,
      system_source: params.report.systemSource ?? "USER",
    },
    params.rowsScanned,
  );
}
