import { promotionExecutionStopped } from "#shared/promotion/execution-health.ts";
import type { ReportEnvelopeV1 } from "#shared/reports/report.ts";
import { readStormNewsLedger } from "./store.ts";

export async function includeStormNewsReport(
  report: ReportEnvelopeV1,
): Promise<ReportEnvelopeV1> {
  const { drafts, health } = await readStormNewsLedger();
  if (drafts.length === 0 && health.consecutiveFailures === 0) return report;
  const stopped = promotionExecutionStopped(health);
  const pending = drafts.filter(({ decision }) => decision === "pending");
  const approved = drafts.findLast(({ decision }) => decision === "approved");
  const id = "storm-weekly-news";
  const receipts = approved?.receipts ?? [];
  const reportEvidence = pending.map((draft) => ({
    id: `storm-news-${draft.id}`,
    source: "Private Storm news draft",
    observedAt: report.completedAt,
    status: "success" as const,
    url: `https://hub.tailnet-1a49.ts.net/api/v1/promotion/news/${draft.id}`,
    excerpt: draft.reason,
  }));
  const destinationsLeft =
    approved === undefined
      ? []
      : approved.approvedTargets.filter(
          (target) => !receipts.some(({ targetId }) => target === targetId),
        );
  const summary = [
    `${String(pending.length)} drafts awaiting review.`,
    `${String(health.consecutiveFailures)} consecutive failed scans.`,
    health.failedDays !== undefined && health.failedDays.length > 0
      ? `Pacific failure dates: ${health.failedDays.join(", ")}.`
      : "",
    stopped
      ? "Weekly scans stopped after three failed Pacific days. Resume after addressing the failure."
      : "",
    destinationsLeft.length > 0
      ? `Approved update awaits ${destinationsLeft.join(", ")}.`
      : "",
  ]
    .filter(Boolean)
    .join(" ");
  return {
    ...report,
    verdict: stopped ? "attention" : report.verdict,
    checks: [
      ...report.checks,
      {
        id,
        label: "Weekly Storm news",
        required: true,
        status: health.consecutiveFailures > 0 ? "failed" : "passed",
        evidenceReceiptIds: [id, ...reportEvidence.map((item) => item.id)],
        summary,
      },
    ],
    evidence: [
      ...report.evidence,
      {
        id,
        source: "Durable weekly draft ledger",
        observedAt: report.completedAt,
        status: "success",
        excerpt: summary,
      },
      ...reportEvidence,
      ...receipts.map(({ targetId, url }) => ({
        id: `storm-news-receipt-${targetId}`,
        source: "Verified Storm news receipt",
        observedAt: report.completedAt,
        status: "success" as const,
        url,
      })),
    ],
    actions: [
      ...report.actions,
      ...pending.map(
        ({ id: draftId }) =>
          `Review Storm draft ${draftId} with toolkit promotion news show ${draftId}.`,
      ),
      ...(stopped
        ? [
            "Inspect the last weekly execution in Temporal, then use toolkit promotion news resume-scan.",
          ]
        : []),
    ],
  };
}
