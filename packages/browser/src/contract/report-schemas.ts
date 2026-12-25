import { z } from "zod";
import { ScopeNameSchema } from "./schemas.ts";

/** Sorts by creation time, and is safe to use as a directory name. */
export const ReportIdSchema = z.string().regex(/^rpt_\d{13}_[\da-f]{8}$/u);

const ReportStepSchema = z.object({
  timestamp: z.string(),
  /** What was done and to what, never the text that was typed. */
  step: z.string(),
  ok: z.boolean(),
  /** How many times in a row the step ran. */
  count: z.number().int().positive(),
});
export type ReportStep = z.infer<typeof ReportStepSchema>;

const FailedRequestSchema = z.object({
  timestamp: z.string(),
  method: z.string(),
  url: z.string(),
  /** Null when the request got no answer. */
  status: z.number().int().nullable(),
  error: z.string().nullable(),
});
export type FailedRequest = z.infer<typeof FailedRequestSchema>;

const ReportScreenshotSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("saved") }),
  z.object({
    status: z.enum(["withheld", "unavailable"]),
    reason: z.string(),
  }),
]);
export type ReportScreenshot = z.infer<typeof ReportScreenshotSchema>;

export const FailureReportSchema = z.object({
  id: ReportIdSchema,
  createdAt: z.string(),
  host: z.string(),
  scope: ScopeNameSchema,
  profileName: z.string().nullable(),
  agentId: z.string().nullable(),
  sessionId: z.string(),
  tabId: z.string(),
  /** Whether the browser failed, or a caller judged the page a failure. */
  source: z.enum(["browser", "caller"]),
  reason: z.string(),
  url: z.string(),
  title: z.string(),
  steps: z.array(ReportStepSchema),
  /**
   * What Chromium logged, such as blocked content. Patchright hides the page's
   * own console output, because reading it would reveal the automation.
   */
  browserErrors: z.array(
    z.object({ timestamp: z.string(), message: z.string() }),
  ),
  failedRequests: z.array(FailedRequestSchema),
  screenshot: ReportScreenshotSchema,
});
export type FailureReport = z.infer<typeof FailureReportSchema>;

const FailureReportSummarySchema = FailureReportSchema.pick({
  id: true,
  createdAt: true,
  host: true,
  scope: true,
  profileName: true,
  source: true,
  reason: true,
  url: true,
  title: true,
}).extend({ hasScreenshot: z.boolean() });
export type FailureReportSummary = z.infer<typeof FailureReportSummarySchema>;

export function summarizeReport(report: FailureReport): FailureReportSummary {
  return {
    id: report.id,
    createdAt: report.createdAt,
    host: report.host,
    scope: report.scope,
    profileName: report.profileName,
    source: report.source,
    reason: report.reason,
    url: report.url,
    title: report.title,
    hasScreenshot: report.screenshot.status === "saved",
  };
}

const FailureReportDetailSchema = z.object({
  report: FailureReportSchema,
  /** The visible page as a JPEG. */
  screenshotBase64: z.string().nullable(),
});
export type FailureReportDetail = z.infer<typeof FailureReportDetailSchema>;

export const CreateReportInputSchema = z.object({
  tabId: z.string().min(1),
  reason: z.string().trim().min(1).max(2000),
});
export type CreateReportInput = z.infer<typeof CreateReportInputSchema>;

export const ListReportsInputSchema = z.object({
  /** Matches the site, profile, title, or reason. */
  query: z.string().max(200).optional(),
  limit: z.number().int().min(1).max(200).default(50),
});
export type ListReportsInput = z.infer<typeof ListReportsInputSchema>;
