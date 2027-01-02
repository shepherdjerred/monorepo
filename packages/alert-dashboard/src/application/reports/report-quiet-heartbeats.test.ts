import { Temporal } from "@js-temporal/polyfill";
import { it, expect } from "vitest";
import { digestPeriodKey } from "#domain/ops-period";
import { fixedClock } from "#shared/time";
import { createOpsFixture } from "#test-fixtures/ops-services";
import {
  fixtureReportIngestBatch,
  seedReportFixtures,
} from "#test-fixtures/reports-fixture";

async function setup() {
  const now = Temporal.Instant.from("2026-11-22T18:00:00Z");
  const fixture = createOpsFixture(fixedClock(now.toString()));
  await seedReportFixtures({
    reportsRepository: fixture.reportsRepository,
    opsRepository: fixture.repository,
    now,
  });
  return { fixture, now };
}

it("counts only completed clear reports and clear digests skipped as unchanged", async () => {
  const { fixture, now } = await setup();
  const baseline = await fixture.reports.overview();
  const sample = fixtureReportIngestBatch(now).items.find(
    ({ report }) => report.scheduleId === "homelab-audit-daily",
  );
  if (sample === undefined) throw new Error("Missing homelab report fixture");

  await fixture.reports.ingestBatch({
    items: [
      {
        ...sample,
        report: { ...sample.report, reportRunId: "quiet:clear" },
      },
      {
        ...sample,
        report: {
          ...sample.report,
          reportRunId: "quiet:failed",
          execution: "failed",
          verdict: "inconclusive",
        },
      },
      {
        ...sample,
        report: { ...sample.report, reportRunId: "quiet:superseded" },
        skipReason: "superseded",
      },
    ],
  });
  const periodKey = digestPeriodKey("daily", now.subtract({ hours: 48 }));
  const digestKey = `daily:${periodKey}`;
  const digest = fixture.repository.digests.get(digestKey);
  if (digest === undefined) throw new Error("Missing sent digest fixture");
  fixture.repository.digests.set(digestKey, {
    ...digest,
    status: "skipped",
    skipReason: "delivery-disabled",
  });

  const updated = await fixture.reports.overview();
  expect(updated.kpis.quietSkips7d).toBe(baseline.kpis.quietSkips7d + 1);
});
