import {
  ReportEnvelopeV1Schema,
  ReportExecutionSchema,
  ReportVerdictSchema,
} from "@shepherdjerred/ops-model/reports/report-envelope.ts";
import { ReportDeliveryStatusSchema } from "@shepherdjerred/ops-model/reports/report-ingest.ts";
import type { ReportRun as PrismaReportRunRow } from "#generated/prisma/client.ts";
import type { StoredReportRun } from "#application/reports/report-ports";

export function toStoredReportRun(
  row: Omit<PrismaReportRunRow, "scanInventory">,
): StoredReportRun {
  return {
    id: row.id,
    reportType: row.reportType,
    scheduleId: row.scheduleId,
    title: row.title,
    eyebrow: row.eyebrow,
    subject: row.subject,
    mailboxFrom: row.mailboxFrom,
    mailboxTo: row.mailboxTo,
    execution: ReportExecutionSchema.parse(row.execution),
    verdict: ReportVerdictSchema.parse(row.verdict),
    deliveryStatus: ReportDeliveryStatusSchema.parse(row.deliveryStatus),
    skipReason: row.skipReason,
    messageId: row.messageId,
    startedAtNs: row.startedAtNs,
    completedAtNs: row.completedAtNs,
    acceptedAtNs: row.acceptedAtNs,
    receivedAtNs: row.receivedAtNs,
    prUrl: row.prUrl,
    autoMergeEnabled: row.autoMergeEnabled,
    workflowId: row.workflowId,
    runId: row.runId,
    temporalUrl: row.temporalUrl,
    repoSha: row.repoSha,
    findingCount: row.findingCount,
    actionableFindingCount: row.actionableFindingCount,
    failedCheckCount: row.failedCheckCount,
    envelope: ReportEnvelopeV1Schema.parse(row.envelope),
    htmlBody: row.htmlBody,
  };
}

export function toStoredReportDetail(row: PrismaReportRunRow): StoredReportRun {
  const stored = toStoredReportRun(row);
  if (row.reportType === "main-vuln-scan" && row.skipReason === "archived") {
    stored.envelope = ReportEnvelopeV1Schema.parse({
      ...stored.envelope,
      findings: row.scanInventory,
    });
    if (stored.envelope.findings.length !== row.findingCount)
      throw new Error("Incomplete Trivy report inventory");
  }
  return stored;
}
