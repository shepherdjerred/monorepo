import { createLogger } from "#src/logger.ts";
import { scoutScheduledReportLastSuccessTimestamp } from "#src/metrics/reports/report-runs.ts";

const logger = createLogger("schedule-metric-seed");

export type ScheduleMetricSeedClient = {
  report: {
    findMany: (args: {
      where: { isEnabled: true };
      select: { id: true; title: true; systemSource: true };
    }) => PromiseLike<
      readonly { id: number; title: string; systemSource: string | null }[]
    >;
  };
  reportRun: {
    groupBy: (args: {
      by: ["reportId"];
      where: {
        reportId: { in: number[] };
        trigger: "SCHEDULED";
        status: "SUCCESS";
      };
      _max: { startedAt: true };
    }) => PromiseLike<
      readonly { reportId: number; _max: { startedAt: Date | null } }[]
    >;
  };
};

// Seed the per-report "last successful scheduled run" gauge from DB on
// startup. Without this, the `ScoutScheduledReportMissed*` alerts can't fire
// until the next scheduled fire — which for a
// once-a-week report could be 7 days. After this seed, the alert is
// immediately accurate against historical state.
//
// Reports that have never had a successful SCHEDULED run get the gauge
// set to 0 (epoch) — `time() - 0` is huge, so the alert fires
// immediately, which is the correct signal: the report is broken.
export async function seedScheduledReportLastSuccessMetric(
  prisma: ScheduleMetricSeedClient,
): Promise<void> {
  const reports = await prisma.report.findMany({
    where: { isEnabled: true },
    select: { id: true, title: true, systemSource: true },
  });
  const lastSuccessByReportId = new Map<number, Date>();
  if (reports.length > 0) {
    const grouped = await prisma.reportRun.groupBy({
      by: ["reportId"],
      where: {
        reportId: { in: reports.map((report) => report.id) },
        trigger: "SCHEDULED",
        status: "SUCCESS",
      },
      _max: { startedAt: true },
    });
    for (const row of grouped) {
      if (row._max.startedAt !== null) {
        lastSuccessByReportId.set(row.reportId, row._max.startedAt);
      }
    }
  }
  let seededWithRun = 0;
  let seededAsNeverRun = 0;
  for (const report of reports) {
    const lastSuccessAt = lastSuccessByReportId.get(report.id);
    const labels = {
      report_id: report.id.toString(),
      system_source: report.systemSource ?? "USER",
      title: report.title,
    };
    if (lastSuccessAt === undefined) {
      scoutScheduledReportLastSuccessTimestamp.set(labels, 0);
      seededAsNeverRun++;
    } else {
      scoutScheduledReportLastSuccessTimestamp.set(
        labels,
        lastSuccessAt.getTime() / 1000,
      );
      seededWithRun++;
    }
  }
  logger.info(
    `[ScheduleMetricSeed] Seeded ${seededWithRun.toString()} report(s) from history, ${seededAsNeverRun.toString()} marked as never-run (will alert)`,
  );
}
