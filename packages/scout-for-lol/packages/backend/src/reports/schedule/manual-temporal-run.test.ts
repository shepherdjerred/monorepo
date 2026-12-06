import { beforeEach, describe, expect, test, vi } from "vitest";
import { ReportIdSchema } from "@scout-for-lol/data";
import { scoutNotificationWorkflowId } from "@scout-for-lol/temporal";
import type { Report } from "#generated/prisma/client/index.js";
import {
  productAnnouncementIntentKey,
  reportRunAnnouncementId,
} from "#src/temporal/notification/product/announcement.ts";
import {
  testAccountId,
  testChannelId,
  testGuildId,
} from "#src/testing/test-ids.ts";

const mocks = vi.hoisted(() => ({
  reportRunCreate: vi.fn(),
  reportRunUpdateMany: vi.fn(),
  reportRunFindUniqueOrThrow: vi.fn(),
  currentScoutTemporalSupervisor: vi.fn(),
  startScoutManualReport: vi.fn(),
  startScoutNotification: vi.fn(),
  manualHandleResult: vi.fn(),
  notificationHandleResult: vi.fn(),
  getHandle: vi.fn(),
}));

vi.mock("#src/configuration.ts", () => ({
  default: { environment: "dev" },
}));
vi.mock("#src/database/index.ts", () => ({
  prisma: {
    reportRun: {
      create: mocks.reportRunCreate,
      updateMany: mocks.reportRunUpdateMany,
      findUniqueOrThrow: mocks.reportRunFindUniqueOrThrow,
    },
  },
}));
vi.mock("#src/temporal/runtime.ts", () => ({
  currentScoutTemporalSupervisor: mocks.currentScoutTemporalSupervisor,
}));
vi.mock("#src/temporal/starts.ts", () => ({
  startScoutManualReport: mocks.startScoutManualReport,
}));
vi.mock("#src/temporal/pipeline-starts.ts", () => ({
  startScoutNotification: mocks.startScoutNotification,
}));

const { runManualReportWithTemporal } =
  await import("#src/reports/schedule/manual-temporal-run.ts");

const REPORT: Report = {
  id: ReportIdSchema.parse(77),
  serverId: testGuildId("94001"),
  ownerId: testAccountId("94002"),
  channelId: testChannelId("94003"),
  title: "Manual Test Report",
  description: null,
  queryText: "SELECT COUNT(*) AS games FROM match_participants",
  cronExpression: "0 0 * * *",
  scheduleTimezone: "UTC",
  isEnabled: true,
  isSystemManaged: false,
  systemSource: null,
  sourceCompetitionId: null,
  revision: 3,
  lastScheduledRunAt: null,
  lastScheduledLocalDate: null,
  nextScheduledRunAt: null,
  lastRunStatus: null,
  lastRunError: null,
  createdTime: new Date("2026-11-10T00:00:00.000Z"),
  updatedTime: new Date("2026-11-10T00:00:00.000Z"),
};

describe("runManualReportWithTemporal", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const fakeClient = {
      workflow: {
        getHandle: mocks.getHandle,
      },
    };
    mocks.getHandle.mockReturnValue({
      result: mocks.notificationHandleResult,
    });
    mocks.currentScoutTemporalSupervisor.mockReturnValue({
      client: () => fakeClient,
    });
    mocks.reportRunCreate.mockResolvedValue({ id: 501 });
    mocks.reportRunUpdateMany.mockResolvedValue({ count: 0 });
    mocks.startScoutManualReport.mockResolvedValue({
      result: mocks.manualHandleResult,
    });
    mocks.manualHandleResult.mockResolvedValue(undefined);
    mocks.startScoutNotification.mockResolvedValue({
      firstExecutionRunId: "notif-run-1",
    });
    mocks.notificationHandleResult.mockResolvedValue(undefined);
  });

  test("waits for scoutNotificationWorkflow when post is true and deliveryState is PENDING", async () => {
    mocks.reportRunFindUniqueOrThrow
      .mockResolvedValueOnce({
        id: 501,
        status: "SUCCESS",
        errorMessage: null,
        deliveryState: "PENDING",
        deliveryError: null,
        deliveryChannelId: REPORT.channelId,
        renderedContent: "**Manual Test Report**",
        imageS3Key: "test.png",
        rowsReturned: 4,
        rowsScanned: 12,
      })
      .mockResolvedValueOnce({
        id: 501,
        status: "SUCCESS",
        errorMessage: null,
        deliveryState: "DELIVERED",
        deliveryError: null,
        deliveryChannelId: REPORT.channelId,
        renderedContent: "**Manual Test Report**",
        imageS3Key: "test.png",
        rowsReturned: 4,
        rowsScanned: 12,
      });

    const result = await runManualReportWithTemporal(REPORT, true);

    const expectedIntentKey = productAnnouncementIntentKey(
      reportRunAnnouncementId(501),
      { kind: "channel", channelId: REPORT.channelId },
    );
    expect(mocks.startScoutNotification).toHaveBeenCalledWith(
      expect.anything(),
      {
        stage: "dev",
        intentKey: expectedIntentKey,
      },
    );
    expect(mocks.getHandle).toHaveBeenCalledWith(
      scoutNotificationWorkflowId("dev", expectedIntentKey),
    );
    expect(mocks.notificationHandleResult).toHaveBeenCalledTimes(1);
    expect(mocks.reportRunUpdateMany).not.toHaveBeenCalled();
    expect(result).toEqual({
      content: "**Manual Test Report**",
      hasImage: true,
      rowsReturned: 4,
      rowsScanned: 12,
      posted: true,
    });
  });

  test("skips notification workflow when post is false", async () => {
    mocks.reportRunFindUniqueOrThrow.mockResolvedValueOnce({
      id: 501,
      status: "SUCCESS",
      errorMessage: null,
      deliveryState: "NOT_REQUESTED",
      deliveryError: null,
      deliveryChannelId: REPORT.channelId,
      renderedContent: "Preview output",
      imageS3Key: null,
      rowsReturned: 2,
      rowsScanned: 8,
    });

    const result = await runManualReportWithTemporal(REPORT, false);

    expect(mocks.startScoutNotification).not.toHaveBeenCalled();
    expect(mocks.getHandle).not.toHaveBeenCalled();
    expect(result).toEqual({
      content: "Preview output",
      hasImage: false,
      rowsReturned: 2,
      rowsScanned: 8,
      posted: false,
    });
  });

  test("surfaces deliveryError without marking execution FAILED when notification delivery fails", async () => {
    mocks.reportRunFindUniqueOrThrow
      .mockResolvedValueOnce({
        id: 501,
        status: "SUCCESS",
        errorMessage: null,
        deliveryState: "PENDING",
        deliveryError: null,
        deliveryChannelId: REPORT.channelId,
        renderedContent: "**Manual Test Report**",
        imageS3Key: null,
        rowsReturned: 1,
        rowsScanned: 5,
      })
      .mockResolvedValueOnce({
        id: 501,
        status: "SUCCESS",
        errorMessage: null,
        deliveryState: "FAILED",
        deliveryError: "permission-denied",
        deliveryChannelId: REPORT.channelId,
        renderedContent: "**Manual Test Report**",
        imageS3Key: null,
        rowsReturned: 1,
        rowsScanned: 5,
      });

    await expect(runManualReportWithTemporal(REPORT, true)).rejects.toThrow(
      "permission-denied",
    );
    expect(mocks.startScoutNotification).toHaveBeenCalledTimes(1);
    expect(mocks.reportRunUpdateMany).not.toHaveBeenCalled();
  });

  test("does not start notification workflow when artifact freezing already marked delivery FAILED", async () => {
    mocks.reportRunFindUniqueOrThrow.mockResolvedValueOnce({
      id: 501,
      status: "SUCCESS",
      errorMessage: null,
      deliveryState: "FAILED",
      deliveryError: "S3 unavailable",
      deliveryChannelId: REPORT.channelId,
      renderedContent: "**Manual Test Report**",
      imageS3Key: "test.png",
      rowsReturned: 1,
      rowsScanned: 5,
    });

    await expect(runManualReportWithTemporal(REPORT, true)).rejects.toThrow(
      "S3 unavailable",
    );
    expect(mocks.startScoutNotification).not.toHaveBeenCalled();
    expect(mocks.reportRunUpdateMany).not.toHaveBeenCalled();
  });
});
