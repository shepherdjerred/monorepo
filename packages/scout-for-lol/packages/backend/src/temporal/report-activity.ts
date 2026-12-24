import { ApplicationFailure } from "@temporalio/common";
import type { ScoutReportActivityInput } from "@scout-for-lol/temporal/contracts";
import { ReportRunIdSchema, type ReportRunId } from "@scout-for-lol/data";
import {
  unscopedPrisma,
  type UnscopedPrismaClient,
} from "#src/database/tenancy/unscoped.ts";
import { runReport } from "#src/reports/runner.ts";
import { runScheduledReportOccurrence } from "#src/reports/schedule/scheduler.ts";
import { InvalidSavedQueryError } from "#src/reports/query/query-engine.ts";

type ScoutReportRecord = Awaited<
  ReturnType<UnscopedPrismaClient["report"]["findUnique"]>
>;

function parseManualRunId(
  input: ScoutReportActivityInput,
): ReportRunId | undefined {
  if (input.source === "schedule") return undefined;
  const result = ReportRunIdSchema.safeParse(Number(input.runId));
  if (!result.success) {
    throw ApplicationFailure.nonRetryable(
      "Manual report execution requires a valid run ID",
      "InvalidReportRunId",
    );
  }
  return result.data;
}

async function isCompletedManualRun(
  manualRunId: ReportRunId | undefined,
  database: UnscopedPrismaClient,
): Promise<boolean> {
  if (manualRunId === undefined) return false;
  const existingRun = await database.reportRun.findUnique({
    where: { id: manualRunId },
    select: { status: true },
  });
  return existingRun?.status === "SUCCESS";
}

function reportExecutionIsStale(
  report: ScoutReportRecord,
  input: ScoutReportActivityInput,
): boolean {
  return (
    report?.revision !== input.revision ||
    (input.source === "schedule" && !report.isEnabled)
  );
}

async function markStaleReportExecution(
  input: ScoutReportActivityInput,
  manualRunId: ReportRunId | undefined,
  database: UnscopedPrismaClient,
): Promise<void> {
  if (manualRunId !== undefined) {
    await database.reportRun.updateMany({
      where: { id: manualRunId, status: "RUNNING" },
      data: {
        status: "FAILED",
        completedAt: new Date(),
        errorMessage:
          "Report definition changed, was disabled, or was deleted before execution.",
      },
    });
  }
  if (input.source === "schedule") {
    await database.reportRun.updateMany({
      where: {
        temporalWorkflowRunId: input.workflowRunId,
        status: "RUNNING",
      },
      data: {
        status: "FAILED",
        completedAt: new Date(),
        errorMessage:
          "Scheduled report definition changed, was disabled, or was deleted before execution could resume.",
      },
    });
  }
}

async function executeScheduledReport(
  input: ScoutReportActivityInput,
  report: NonNullable<ScoutReportRecord>,
  database: UnscopedPrismaClient,
): Promise<void> {
  try {
    await runScheduledReportOccurrence({
      prisma: database,
      report,
      workflowRunId: input.workflowRunId,
    });
  } catch (error: unknown) {
    if (error instanceof InvalidSavedQueryError) {
      throw ApplicationFailure.nonRetryable(error.message, "InvalidSavedQuery");
    }
    throw error;
  }
}

async function executeManualReport(
  input: ScoutReportActivityInput,
  report: NonNullable<ScoutReportRecord>,
  runId: ReportRunId,
  database: UnscopedPrismaClient,
): Promise<void> {
  const existingRun = await database.reportRun.findUniqueOrThrow({
    where: { id: runId },
    select: { status: true },
  });
  if (existingRun.status === "FAILED") {
    const reopened = await database.reportRun.updateMany({
      where: { id: runId, status: "FAILED" },
      data: {
        status: "RUNNING",
        completedAt: null,
        durationMs: null,
        errorMessage: null,
        rowsReturned: 0,
        rowsScanned: 0,
        renderedContent: null,
        imageS3Key: null,
        imageByteSize: null,
        visualizationS3Key: null,
        visualizationByteSize: null,
        deliveryState: input.post ? "PENDING" : "NOT_REQUESTED",
        deliveryError: null,
        deliveredAt: null,
      },
    });
    if (reopened.count === 0) {
      throw new Error(
        `Manual report run ${runId.toString()} changed while preparing its retry`,
      );
    }
  } else if (existingRun.status !== "RUNNING") {
    throw ApplicationFailure.nonRetryable(
      `Manual report run ${runId.toString()} is already ${existingRun.status}`,
      "InvalidReportRunState",
    );
  }
  try {
    await runReport({
      prisma: database,
      report,
      trigger: "MANUAL",
      runId,
      deliveryRequested: input.post,
    });
  } catch (error: unknown) {
    if (error instanceof InvalidSavedQueryError) {
      throw ApplicationFailure.nonRetryable(error.message, "InvalidSavedQuery");
    }
    throw error;
  }
}

export async function runScoutReportActivity(
  input: ScoutReportActivityInput,
  database: UnscopedPrismaClient = unscopedPrisma,
): Promise<void> {
  const reportId = Number(input.reportId);
  if (!Number.isSafeInteger(reportId) || reportId <= 0) {
    throw ApplicationFailure.nonRetryable(
      `Invalid report ID ${input.reportId}`,
      "InvalidReportId",
    );
  }
  const manualRunId = parseManualRunId(input);
  const report = await database.report.findUnique({
    where: { id: reportId },
  });
  // A completed manual run already minted its durable notification intent
  // atomically with its SUCCESS commit; an Activity retry must not re-run it
  // even if the report definition has since changed.
  if (await isCompletedManualRun(manualRunId, database)) {
    return;
  }
  if (reportExecutionIsStale(report, input)) {
    await markStaleReportExecution(input, manualRunId, database);
    return;
  }
  if (report === null) {
    throw new Error("Report disappeared after the execution staleness check");
  }
  if (input.source === "schedule") {
    await executeScheduledReport(input, report, database);
    return;
  }
  if (manualRunId === undefined) {
    throw new Error("Missing manual run ID");
  }
  await executeManualReport(input, report, manualRunId, database);
}
