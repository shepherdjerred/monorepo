import { DiscordChannelIdSchema } from "@scout-for-lol/data";
import { scoutNotificationWorkflowId } from "@scout-for-lol/temporal";
import type { Report } from "#generated/prisma/client/index.js";
import configuration from "#src/configuration.ts";
import { prisma } from "#src/database/index.ts";
import {
  productAnnouncementIntentKey,
  reportRunAnnouncementId,
} from "#src/temporal/notification/product/announcement.ts";
import { startScoutNotification } from "#src/temporal/pipeline-starts.ts";
import { currentScoutTemporalSupervisor } from "#src/temporal/runtime.ts";
import { startScoutManualReport } from "#src/temporal/starts.ts";

export async function runManualReportWithTemporal(
  report: Report,
  post: boolean,
): Promise<{
  content: string;
  hasImage: boolean;
  rowsReturned: number;
  rowsScanned: number;
  posted: boolean;
}> {
  const run = await prisma.reportRun.create({
    data: {
      reportId: report.id,
      serverId: report.serverId,
      deliveryChannelId: report.channelId,
      deliveryServerId: report.serverId,
      trigger: "MANUAL",
      status: "RUNNING",
      startedAt: new Date(),
      querySnapshot: report.queryText,
    },
  });
  let client: ReturnType<
    NonNullable<ReturnType<typeof currentScoutTemporalSupervisor>>["client"]
  >;
  try {
    const supervisor = currentScoutTemporalSupervisor();
    if (supervisor === undefined) throw new Error("Temporal is unavailable");
    client = supervisor.client();
    const handle = await startScoutManualReport(client, {
      stage: configuration.environment,
      reportId: report.id.toString(),
      revision: report.revision,
      runId: run.id.toString(),
      source: "manual",
      post,
    });
    await handle.result();
  } catch (error) {
    await prisma.reportRun.updateMany({
      where: { id: run.id, status: "RUNNING" },
      data: {
        status: "FAILED",
        completedAt: new Date(),
        errorMessage: error instanceof Error ? error.message : String(error),
      },
    });
    throw error;
  }
  let completed = await prisma.reportRun.findUniqueOrThrow({
    where: { id: run.id },
  });
  if (completed.status !== "SUCCESS") {
    throw new Error(completed.errorMessage ?? "Report execution failed");
  }
  if (post && completed.deliveryState === "PENDING") {
    const channelId = DiscordChannelIdSchema.parse(
      completed.deliveryChannelId ?? report.channelId,
    );
    const intentKey = productAnnouncementIntentKey(
      reportRunAnnouncementId(run.id),
      { kind: "channel", channelId },
    );
    await startScoutNotification(client, {
      stage: configuration.environment,
      intentKey,
    });
    await client.workflow
      .getHandle(
        scoutNotificationWorkflowId(configuration.environment, intentKey),
      )
      .result();
    completed = await prisma.reportRun.findUniqueOrThrow({
      where: { id: run.id },
    });
  }
  if (post && completed.deliveryState !== "DELIVERED") {
    throw new Error(
      completed.deliveryError ?? "Report delivery did not complete",
    );
  }
  return {
    content: completed.renderedContent ?? "",
    hasImage: completed.imageS3Key !== null,
    rowsReturned: completed.rowsReturned,
    rowsScanned: completed.rowsScanned,
    posted: completed.deliveryState === "DELIVERED",
  };
}
