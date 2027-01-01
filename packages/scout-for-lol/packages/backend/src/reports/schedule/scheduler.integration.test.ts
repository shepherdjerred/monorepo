import type { ReportId } from "@scout-for-lol/data";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { runScheduledReportOccurrence } from "#src/reports/schedule/scheduler.ts";
import { runScoutReportActivity } from "#src/temporal/report-activity.ts";
import { scoutScheduledReportLastSuccessTimestamp } from "#src/metrics/reports/report-runs.ts";
import {
  createTestDatabase,
  deleteIfExists,
} from "#src/testing/test-database.ts";
import {
  testAccountId,
  testChannelId,
  testGuildId,
} from "#src/testing/test-ids.ts";

const { prisma } = createTestDatabase("scheduler-test");

beforeEach(async () => {
  await cleanup();
});

afterAll(async () => {
  await cleanup();
  await prisma.$disconnect();
});

const REPORT_DEFAULTS = {
  serverId: testGuildId("999001"),
  ownerId: testAccountId("999002"),
  channelId: testChannelId("999003"),
  description: null,
  queryText:
    "SELECT player, score FROM competition_rank WHERE game_creation_at >= CURRENT_TIMESTAMP - INTERVAL '30 days' AND competition_id = 0 GROUP BY player DURING LAST 30 DAYS ORDER BY score DESC LIMIT 10",
  isEnabled: true,
  isSystemManaged: false,
  systemSource: null,
  sourceCompetitionId: null,
  cronExpression: "0 0 * * *",
  scheduleTimezone: "America/Los_Angeles",
} as const;

/** Run one occurrence of a report whose query has no data, so the run fails. */
async function runFailingOccurrence(
  reportId: ReportId,
  workflowRunId: string,
  now: Date,
): Promise<void> {
  const report = await prisma.report.findFirstOrThrow({
    where: { id: reportId },
  });
  await expect(
    runScheduledReportOccurrence({ prisma, report, workflowRunId, now }),
  ).rejects.toThrow();
}

describe("runScheduledReportOccurrence", () => {
  test("writes nothing when the report is not due", async () => {
    const future = new Date(Date.now() + 60 * 60 * 1000);
    await prisma.report.create({
      data: {
        ...REPORT_DEFAULTS,
        title: "Not yet due",
        nextScheduledRunAt: future,
        createdTime: new Date(),
        updatedTime: new Date(),
      },
    });

    const before = await prisma.report.findFirstOrThrow({
      orderBy: { id: "asc" },
    });
    expect(
      await runScheduledReportOccurrence({
        prisma,
        report: before,
        workflowRunId: "not-due",
      }),
    ).toBeNull();

    const after = await prisma.report.findUniqueOrThrow({
      where: { id: before.id },
    });
    expect(after.nextScheduledRunAt?.getTime()).toBe(future.getTime());
    expect(after.lastScheduledRunAt).toBeNull();
    const runs = await prisma.reportRun.findMany();
    expect(runs).toHaveLength(0);
  });

  // Bug B regression: even if `runReport` errors before its own finally
  // (or — more commonly — its catch block runs), the scheduler must still
  // write `lastScheduledRunAt = now` and advance `nextScheduledRunAt`,
  // because the dispatcher DID attempt a fire. Without that write, the
  // staleness alert keeps reading the stale value indefinitely.
  test("advances nextScheduledRunAt and sets lastScheduledRunAt even when runReport errors", async () => {
    const due = new Date(Date.now() - 60 * 1000);
    const report = await prisma.report.create({
      data: {
        ...REPORT_DEFAULTS,
        title: "Always failing",
        nextScheduledRunAt: due,
        createdTime: new Date(),
        updatedTime: new Date(),
      },
    });

    const now = new Date();
    await runFailingOccurrence(report.id, "first", now);

    const after = await prisma.report.findUniqueOrThrow({
      where: { id: report.id },
    });
    expect(after.nextScheduledRunAt?.getTime()).toBeGreaterThan(now.getTime());
    expect(after.lastScheduledRunAt?.getTime()).toBe(now.getTime());

    // A second occurrence in the same minute must NOT double-fire.
    expect(
      await runScheduledReportOccurrence({
        prisma,
        report: after,
        workflowRunId: "second",
        now,
      }),
    ).toBeNull();
  });

  test("freshness gauge is not set when a scheduled run errored", async () => {
    const due = new Date(Date.now() - 60 * 1000);
    const report = await prisma.report.create({
      data: {
        ...REPORT_DEFAULTS,
        title: "Will not update the gauge",
        nextScheduledRunAt: due,
        createdTime: new Date(),
        updatedTime: new Date(),
      },
    });

    // Manually pre-seed the gauge to a known epoch value. The runner is
    // expected to throw (no data in `competition_rank`), so the gauge
    // must NOT advance — that's how a MANUAL run is prevented from
    // silencing the missed-schedule alert.
    scoutScheduledReportLastSuccessTimestamp.set(
      {
        report_id: report.id.toString(),
        system_source: "USER",
        title: report.title,
      },
      42,
    );

    await runFailingOccurrence(report.id, "gauge", new Date());

    const snapshot = await scoutScheduledReportLastSuccessTimestamp.get();
    const value =
      snapshot.values.find((v) => v.labels.report_id === report.id.toString())
        ?.value ?? null;
    expect(value).toBe(42);
  });

  test("suppresses a second claimed run on the same local date", async () => {
    const now = new Date("2026-07-12T18:00:00.000Z");
    const report = await prisma.report.create({
      data: {
        ...REPORT_DEFAULTS,
        title: "Local date idempotency",
        nextScheduledRunAt: new Date(now.getTime() - 60_000),
        createdTime: now,
        updatedTime: now,
      },
    });

    await runFailingOccurrence(report.id, "first", now);
    await prisma.report.update({
      where: { id: report.id },
      data: { nextScheduledRunAt: new Date(now.getTime() - 30_000) },
    });
    const rescheduled = await prisma.report.findUniqueOrThrow({
      where: { id: report.id },
    });
    expect(
      await runScheduledReportOccurrence({
        prisma,
        report: rescheduled,
        workflowRunId: "second",
        now: new Date(now.getTime() + 60_000),
      }),
    ).toBeNull();

    expect(
      await prisma.reportRun.count({ where: { reportId: report.id } }),
    ).toBe(1);
  });

  test("keys delayed runs to the scheduled local date across midnight", async () => {
    const firstScheduledAt = new Date("2026-07-13T06:59:00.000Z");
    const firstWorkerRunAt = new Date("2026-07-13T07:01:00.000Z");
    const report = await prisma.report.create({
      data: {
        ...REPORT_DEFAULTS,
        title: "Delayed across midnight",
        nextScheduledRunAt: firstScheduledAt,
        createdTime: firstScheduledAt,
        updatedTime: firstScheduledAt,
      },
    });

    await runFailingOccurrence(report.id, "first", firstWorkerRunAt);
    const afterFirst = await prisma.report.findUniqueOrThrow({
      where: { id: report.id },
    });
    expect(afterFirst.lastScheduledLocalDate).toBe("2026-07-12");

    const secondScheduledAt = new Date("2026-07-13T07:02:00.000Z");
    await prisma.report.update({
      where: { id: report.id },
      data: { nextScheduledRunAt: secondScheduledAt },
    });
    await runFailingOccurrence(
      report.id,
      "second",
      new Date("2026-07-13T07:03:00.000Z"),
    );

    const afterSecond = await prisma.report.findUniqueOrThrow({
      where: { id: report.id },
    });
    expect(afterSecond.lastScheduledLocalDate).toBe("2026-07-13");
    expect(
      await prisma.reportRun.count({ where: { reportId: report.id } }),
    ).toBe(2);
  });
});

test("retries a claimed Temporal occurrence without creating a second run", async () => {
  const now = new Date("2026-08-24T12:00:00.000Z");
  const report = await prisma.report.create({
    data: {
      ...REPORT_DEFAULTS,
      title: "Crash-safe occurrence",
      queryText: "this is not ScoutQL",
      nextScheduledRunAt: new Date(now.getTime() - 60_000),
      createdTime: now,
      updatedTime: now,
    },
  });

  await expect(
    runScheduledReportOccurrence({
      prisma,
      report,
      workflowRunId: "temporal-workflow-run-1",
      now,
    }),
  ).rejects.toThrow();
  const afterFirst = await prisma.report.findUniqueOrThrow({
    where: { id: report.id },
  });
  const firstRun = await prisma.reportRun.findUniqueOrThrow({
    where: { temporalWorkflowRunId: "temporal-workflow-run-1" },
  });
  expect(firstRun.status).toBe("FAILED");

  await expect(
    runScheduledReportOccurrence({
      prisma,
      report: afterFirst,
      workflowRunId: "temporal-workflow-run-1",
      now: new Date(now.getTime() + 30_000),
    }),
  ).rejects.toThrow();
  expect(await prisma.reportRun.count({ where: { reportId: report.id } })).toBe(
    1,
  );
  const retriedRun = await prisma.reportRun.findUniqueOrThrow({
    where: { temporalWorkflowRunId: "temporal-workflow-run-1" },
  });
  expect(retriedRun.id).toBe(firstRun.id);
  expect(retriedRun.status).toBe("FAILED");
  const afterRetry = await prisma.report.findUniqueOrThrow({
    where: { id: report.id },
  });
  expect(afterRetry.nextScheduledRunAt?.getTime()).toBe(
    afterFirst.nextScheduledRunAt?.getTime(),
  );
});

test("disabled reports can still be run manually", async () => {
  const now = new Date("2026-08-24T12:00:00.000Z");
  const report = await prisma.report.create({
    data: {
      ...REPORT_DEFAULTS,
      title: "Disabled manual report",
      queryText: "this is not ScoutQL",
      isEnabled: false,
      nextScheduledRunAt: null,
      createdTime: now,
      updatedTime: now,
    },
  });
  const run = await prisma.reportRun.create({
    data: {
      reportId: report.id,
      serverId: report.serverId,
      trigger: "MANUAL",
      status: "RUNNING",
      startedAt: now,
      querySnapshot: report.queryText,
    },
  });

  await expect(
    runScoutReportActivity(
      {
        stage: "dev",
        reportId: report.id.toString(),
        revision: report.revision,
        runId: run.id.toString(),
        source: "manual",
        post: false,
        workflowRunId: "disabled-manual-run",
      },
      prisma,
    ),
  ).rejects.toThrow();
  await expect(
    prisma.reportRun.findUniqueOrThrow({ where: { id: run.id } }),
  ).resolves.toMatchObject({ status: "FAILED" });
});

test("marks a pre-created manual run failed when its report revision is stale", async () => {
  const now = new Date("2026-08-24T12:00:00.000Z");
  const report = await prisma.report.create({
    data: {
      ...REPORT_DEFAULTS,
      title: "Stale manual run",
      nextScheduledRunAt: null,
      createdTime: now,
      updatedTime: now,
    },
  });
  const run = await prisma.reportRun.create({
    data: {
      reportId: report.id,
      serverId: report.serverId,
      trigger: "MANUAL",
      status: "RUNNING",
      startedAt: now,
      querySnapshot: report.queryText,
    },
  });

  await runScoutReportActivity(
    {
      stage: "dev",
      reportId: report.id.toString(),
      revision: report.revision + 1,
      runId: run.id.toString(),
      source: "manual",
      post: false,
      workflowRunId: "stale-manual-run",
    },
    prisma,
  );

  await expect(
    prisma.reportRun.findUniqueOrThrow({ where: { id: run.id } }),
  ).resolves.toMatchObject({
    status: "FAILED",
    errorMessage:
      "Report definition changed, was disabled, or was deleted before execution.",
  });
});

async function cleanup(): Promise<void> {
  await deleteIfExists(() => prisma.reportRun.deleteMany());
  await deleteIfExists(() => prisma.report.deleteMany());
}
