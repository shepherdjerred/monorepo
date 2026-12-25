import * as opsReportEnvelope from "@shepherdjerred/ops-model/reports/report-envelope.ts";

export type ReportEvidenceReceiptV1 = opsReportEnvelope.ReportEvidenceReceiptV1;
export type ReportCheckV1 = opsReportEnvelope.ReportCheckV1;
export type ReportRemediationV1 = opsReportEnvelope.ReportRemediationV1;

export const ReportEnvelopeV1Schema = opsReportEnvelope.ReportEnvelopeV1Schema;
export type ReportEnvelopeV1 = opsReportEnvelope.ReportEnvelopeV1;

/** What an Activity report states; delivery adds the run it came from. */
export type ActivityReportInput = Omit<
  ReportEnvelopeV1,
  "schemaVersion" | "reportRunId" | "completedAt" | "provenance"
> & {
  provenance?: Omit<ReportEnvelopeV1["provenance"], "workflowId" | "runId">;
};
