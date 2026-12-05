import { afterEach, describe, expect, test, vi } from "vitest";
import { scoutScheduledReportLastSuccessTimestamp } from "#src/metrics/reports/report-runs.ts";
import {
  seedScheduledReportLastSuccessMetric,
  type ScheduleMetricSeedClient,
} from "#src/reports/schedule/schedule-metric-seed.ts";

describe("seedScheduledReportLastSuccessMetric", () => {
  afterEach(() => {
    scoutScheduledReportLastSuccessTimestamp.reset();
    vi.restoreAllMocks();
  });

  test("seeds all enabled reports using a single grouped ReportRun query", async () => {
    const t1 = new Date("2026-12-01T12:00:00.000Z");
    const t2 = new Date("2026-12-04T06:30:00.000Z");

    const findMany = vi.fn(() =>
      Promise.resolve([
        { id: 10, title: "Weekly Digest", systemSource: "COMPETITION" },
        { id: 20, title: "Never Succeeded", systemSource: null },
        { id: 30, title: "Daily Recap", systemSource: "SYSTEM" },
      ]),
    );
    const groupBy = vi.fn(() =>
      Promise.resolve([
        { reportId: 10, _max: { startedAt: t1 } },
        { reportId: 30, _max: { startedAt: t2 } },
      ]),
    );

    const prisma: ScheduleMetricSeedClient = {
      report: { findMany },
      reportRun: { groupBy },
    };

    await seedScheduledReportLastSuccessMetric(prisma);

    expect(findMany).toHaveBeenCalledTimes(1);
    expect(groupBy).toHaveBeenCalledTimes(1);
    expect(groupBy).toHaveBeenCalledWith({
      by: ["reportId"],
      where: {
        reportId: { in: [10, 20, 30] },
        trigger: "SCHEDULED",
        status: "SUCCESS",
      },
      _max: { startedAt: true },
    });

    const metric = await scoutScheduledReportLastSuccessTimestamp.get();
    expect(metric.values).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          labels: {
            report_id: "10",
            system_source: "COMPETITION",
            title: "Weekly Digest",
          },
          value: t1.getTime() / 1000,
        }),
        expect.objectContaining({
          labels: {
            report_id: "20",
            system_source: "USER",
            title: "Never Succeeded",
          },
          value: 0,
        }),
        expect.objectContaining({
          labels: {
            report_id: "30",
            system_source: "SYSTEM",
            title: "Daily Recap",
          },
          value: t2.getTime() / 1000,
        }),
      ]),
    );
  });

  test("skips ReportRun groupBy when no enabled reports exist", async () => {
    const findMany = vi.fn(() => Promise.resolve([]));
    const groupBy = vi.fn(() => Promise.resolve([]));
    const prisma: ScheduleMetricSeedClient = {
      report: { findMany },
      reportRun: { groupBy },
    };

    await seedScheduledReportLastSuccessMetric(prisma);

    expect(findMany).toHaveBeenCalledTimes(1);
    expect(groupBy).not.toHaveBeenCalled();
  });

  test("treats null _max.startedAt as never-run (0)", async () => {
    const findMany = vi.fn(() =>
      Promise.resolve([{ id: 42, title: "Null Max", systemSource: null }]),
    );
    const groupBy = vi.fn(() =>
      Promise.resolve([{ reportId: 42, _max: { startedAt: null } }]),
    );
    const prisma: ScheduleMetricSeedClient = {
      report: { findMany },
      reportRun: { groupBy },
    };

    await seedScheduledReportLastSuccessMetric(prisma);

    const metric = await scoutScheduledReportLastSuccessTimestamp.get();
    expect(metric.values).toEqual([
      expect.objectContaining({
        labels: {
          report_id: "42",
          system_source: "USER",
          title: "Null Max",
        },
        value: 0,
      }),
    ]);
  });
});
