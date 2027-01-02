/**
 * The `ReportRepository` contract, run on the in-memory twin in the `ci` tier
 * (`report-repository.memory.contract.test.ts`) and on PostgreSQL in the
 * `extended` tier (`report-repository.postgres.contract.integration.test.ts`).
 *
 * Every case title carries one divergence tag (`[unique]`, `[order]`,
 * `[page]`, `[time]`, `[case]`, `[txn]`).
 */
import { Temporal } from "@js-temporal/polyfill";
import {
  ReportRunIngestItemSchema,
  type ReportRunIngestItem,
} from "@shepherdjerred/ops-model/reports/report-ingest.ts";
import {
  runStoreContractCase,
  type StoreContractCase,
  type StoreHarness,
} from "@shepherdjerred/test-postgres/contract";
import { describe, expect, it } from "vitest";
import type { ReportRepository } from "#application/reports/report-ports";

type ReportContractCase = StoreContractCase<ReportRepository>;

function ns(iso: string): bigint {
  return Temporal.Instant.from(iso).epochNanoseconds;
}

function makeReportItem(options: {
  readonly id: string;
  readonly scheduleId?: string;
  readonly reportType?: string;
  readonly completedAt: string;
  readonly verdict?: "clear" | "changed" | "attention";
  readonly deliveryStatus?: "sent" | "skipped" | "failed";
  readonly skipReason?: "unchanged" | "archived";
  readonly prUrl?: string;
  readonly htmlBody?: string;
  readonly findings?: readonly {
    readonly id: string;
    readonly severity: "high" | "medium" | "low" | "critical";
    readonly title: string;
    readonly summary: string;
    readonly actionable: boolean;
  }[];
}): ReportRunIngestItem {
  const completed = Temporal.Instant.from(options.completedAt);
  const startedAt = completed.subtract({ seconds: 30 }).toString();
  const reportType = options.reportType ?? "link-rot-scan";
  const scheduleId = options.scheduleId ?? "link-rot-scan-weekly";
  const deliveryStatus = options.deliveryStatus ?? "sent";
  return ReportRunIngestItemSchema.parse({
    report: {
      schemaVersion: 1,
      reportRunId: options.id,
      reportType,
      title: `Report ${options.id}`,
      scheduleId,
      startedAt,
      completedAt: options.completedAt,
      execution: "complete",
      verdict: options.verdict ?? "clear",
      headline: `Headline for ${options.id}`,
      checks: [
        {
          id: "c1",
          label: "Check",
          required: true,
          status: "passed",
          summary: "OK",
          evidenceReceiptIds: ["e1"],
        },
      ],
      evidence: [
        {
          id: "e1",
          source: reportType,
          origin: "declared-collector",
          semanticStatus: "passed",
          observedAt: startedAt,
          status: "success",
          exitCode: 0,
        },
      ],
      findings: options.findings ?? [],
      limitations: [],
      actions: [],
      ...(options.prUrl === undefined
        ? {}
        : {
            remediation: {
              outcome: "pr-created",
              prUrl: options.prUrl,
              branchName: "auto/fix",
              commitSha: "abcdef123456",
              autoMergeEnabled: true,
              changedFiles: ["README.md"],
              resolvedCount: 1,
              unresolvedCount: 0,
              summary: "Created PR",
            },
          }),
      provenance: {
        workflowId: `wf-${options.id}`,
        runId: `run-${options.id}`,
        repoSha: "abcdef123456",
      },
    },
    subject: `Subject ${options.id}`,
    eyebrow: "OPS",
    mailboxFrom: "ops@example.com",
    mailboxTo: "recipient@example.com",
    deliveryStatus,
    ...(options.skipReason === undefined
      ? {}
      : { skipReason: options.skipReason }),
    ...(deliveryStatus === "sent"
      ? {
          messageId: `<${options.id}@example.com>`,
          acceptedAt: completed.add({ seconds: 1 }).toString(),
        }
      : {}),
    ...(options.htmlBody === undefined ? {} : { htmlBody: options.htmlBody }),
  });
}

const contractCases: readonly ReportContractCase[] = [
  {
    title:
      "[unique] upsertReportRuns is idempotent by reportRunId and preserves htmlBody when omitted on update",
    async run(h) {
      const receivedAt = ns("2026-11-27T09:00:00.000Z");
      const first = makeReportItem({
        id: "run-1",
        completedAt: "2026-11-27T08:00:00.000Z",
        verdict: "clear",
        htmlBody: "<p>Initial body</p>",
      });
      const res1 = await h.store.upsertReportRuns([first], receivedAt);
      expect(res1).toEqual({ accepted: 1 });

      const second = makeReportItem({
        id: "run-1",
        completedAt: "2026-11-27T08:05:00.000Z",
        verdict: "changed",
      });
      await h.store.upsertReportRuns([second], receivedAt + 1_000_000n);

      const stored = await h.store.getReportRun("run-1");
      expect(stored?.verdict).toBe("changed");
      expect(stored?.htmlBody).toBe("<p>Initial body</p>");
      expect(await h.store.getReportRun("missing-run")).toBeNull();

      const third = makeReportItem({
        id: "run-1",
        completedAt: "2026-11-27T08:05:00.000Z",
        verdict: "changed",
        htmlBody: "<p>Updated body</p>",
      });
      await h.store.upsertReportRuns([third], receivedAt + 2_000_000n);
      const updated = await h.store.getReportRun("run-1");
      expect(updated?.htmlBody).toBe("<p>Updated body</p>");
    },
  },
  {
    title:
      "[order] listReportRuns, listRecentScheduleRuns, and listLatestRunsPerSchedule order by completedAtNs DESC then id DESC",
    async run(h) {
      const t1 = "2026-11-27T08:00:00.000Z";
      const t2 = "2026-11-27T09:00:00.000Z";
      const receivedAt = ns("2026-11-27T10:00:00.000Z");

      await h.store.upsertReportRuns(
        [
          makeReportItem({
            id: "run-a",
            scheduleId: "sched-1",
            completedAt: t1,
          }),
          makeReportItem({
            id: "run-b",
            scheduleId: "sched-1",
            completedAt: t2,
          }),
          makeReportItem({
            id: "run-c",
            scheduleId: "sched-1",
            completedAt: t2,
          }),
          makeReportItem({
            id: "run-d",
            scheduleId: "sched-2",
            completedAt: t1,
          }),
        ],
        receivedAt,
      );

      const all = await h.store.listReportRuns();
      expect(all.map((r) => r.id)).toEqual([
        "run-c",
        "run-b",
        "run-d",
        "run-a",
      ]);

      const recent = await h.store.listRecentScheduleRuns("sched-1", 2);
      expect(recent.map((r) => r.id)).toEqual(["run-c", "run-b"]);

      const latestMap = await h.store.listLatestRunsPerSchedule([
        "sched-1",
        "sched-2",
        "sched-missing",
      ]);
      expect(latestMap.get("sched-1")?.id).toBe("run-c");
      expect(latestMap.get("sched-2")?.id).toBe("run-d");
      expect(latestMap.has("sched-missing")).toBe(false);
    },
  },
  {
    title:
      "[page] listReportRuns cursor pagination traverses ties without gaps or duplicates",
    async run(h) {
      const t1 = "2026-11-27T08:00:00.000Z";
      const t2 = "2026-11-27T09:00:00.000Z";
      await h.store.upsertReportRuns(
        [
          makeReportItem({ id: "r-1", completedAt: t1 }),
          makeReportItem({ id: "r-2", completedAt: t2 }),
          makeReportItem({ id: "r-3", completedAt: t2 }),
          makeReportItem({ id: "r-4", completedAt: t2 }),
        ],
        ns("2026-11-27T10:00:00.000Z"),
      );

      const collected: string[] = [];
      let before: { timestampNs: bigint; id: string } | undefined;
      for (let i = 0; i < 5; i += 1) {
        const page = await h.store.listReportRuns({
          ...(before === undefined ? {} : { before }),
          limit: 2,
        });
        if (page.length === 0) break;
        for (const row of page) collected.push(row.id);
        const tail = page.at(-1);
        if (tail === undefined) break;
        before = { timestampNs: tail.completedAtNs, id: tail.id };
      }
      expect(collected).toEqual(["r-4", "r-3", "r-2", "r-1"]);
    },
  },
  {
    title:
      "[time] sinceCompletedAtNs uses inclusive >= boundary and preserves nanosecond BigInt timestamps",
    async run(h) {
      const t1 = "2026-11-27T08:00:00.123456789Z";
      const t2 = "2026-11-27T08:00:01.000000000Z";
      await h.store.upsertReportRuns(
        [
          makeReportItem({ id: "r-early", completedAt: t1 }),
          makeReportItem({ id: "r-late", completedAt: t2 }),
        ],
        ns("2026-11-27T09:00:00.000Z"),
      );

      const exact = await h.store.listReportRuns({
        sinceCompletedAtNs: ns(t2),
      });
      expect(exact.map((r) => r.id)).toEqual(["r-late"]);
      expect(exact[0]?.completedAtNs).toBe(ns(t2));

      const both = await h.store.listReportRuns({
        sinceCompletedAtNs: ns(t1),
      });
      expect(both.map((r) => r.id)).toEqual(["r-late", "r-early"]);
      expect(both[1]?.completedAtNs).toBe(ns(t1));
    },
  },
  {
    title:
      "[case] listReportRuns filters conjunctively by reportType, excludeReportType, verdict, deliveryStatus, and hasPr",
    async run(h) {
      const t = "2026-11-27T08:00:00.000Z";
      await h.store.upsertReportRuns(
        [
          makeReportItem({
            id: "r-pr",
            reportType: "link-rot-scan",
            verdict: "changed",
            deliveryStatus: "sent",
            prUrl: "https://github.com/example/repo/pull/9999",
            completedAt: t,
          }),
          makeReportItem({
            id: "r-skip",
            reportType: "link-rot-scan",
            verdict: "clear",
            deliveryStatus: "skipped",
            skipReason: "unchanged",
            completedAt: t,
          }),
          makeReportItem({
            id: "r-vuln",
            reportType: "main-vuln-scan",
            verdict: "attention",
            deliveryStatus: "sent",
            completedAt: t,
          }),
        ],
        ns("2026-11-27T09:00:00.000Z"),
      );

      const withPr = await h.store.listReportRuns({ hasPr: true });
      expect(withPr.map((r) => r.id)).toEqual(["r-pr"]);
      const skippedLinkRot = await h.store.listReportRuns({
        reportType: "link-rot-scan",
        deliveryStatus: "skipped",
      });
      expect(skippedLinkRot.map((r) => r.id)).toEqual(["r-skip"]);
      const wrongCase = await h.store.listReportRuns({
        reportType: "LINK-ROT-SCAN",
      });
      expect(wrongCase.map((r) => r.id)).toEqual([]);
      const excludedVuln = await h.store.listReportRuns({
        excludeReportType: "main-vuln-scan",
        verdict: "changed",
      });
      expect(excludedVuln.map((r) => r.id)).toEqual(["r-pr"]);
    },
  },
  {
    title:
      "[txn] batch upsert returns accepted count and empty digest and incident outbox queries return consistent defaults",
    async run(h) {
      const items = [
        makeReportItem({
          id: "batch-1",
          completedAt: "2026-11-27T08:00:00.000Z",
        }),
        makeReportItem({
          id: "batch-2",
          completedAt: "2026-11-27T08:01:00.000Z",
        }),
      ];
      expect(
        await h.store.upsertReportRuns(items, ns("2026-11-27T09:00:00.000Z")),
      ).toEqual({ accepted: 2 });

      expect(await h.store.listDigestRuns()).toEqual([]);
      expect(await h.store.listLatestDigestsByKind()).toEqual({
        daily: null,
        weekly: null,
      });
      expect(await h.store.getDigestRun("daily", "2026-11-27")).toBeNull();
      expect(await h.store.listIncidentMails({ limit: 10 })).toEqual([]);
      expect(await h.store.getIncidentMail("missing")).toBeNull();
      expect(await h.store.incidentOutboxCounts()).toEqual({
        pending: 0,
        failed: 0,
      });
    },
  },
];

export function describeReportRepositoryContract(
  label: string,
  make: () => Promise<StoreHarness<ReportRepository>>,
): void {
  describe(`ReportRepository contract (${label})`, () => {
    for (const contractCase of contractCases) {
      it(contractCase.title, async () => {
        await runStoreContractCase(make, contractCase.run);
      });
    }
  });
}
