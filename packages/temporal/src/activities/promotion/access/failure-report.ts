import { z } from "zod/v4";
import { agentTaskSecretTokens } from "#activities/agent/agent-task-env.ts";
import { createStructuredLogger } from "#observability/logging.ts";
import { redactSecrets } from "#shared/redact.ts";
import {
  browserHttpError,
  requestPromotionBrowser,
  type PromotionBrowserConnection,
} from "./browser-connection.ts";

const jsonLog = createStructuredLogger("promotion-failure-report");
const REPORT_TIMEOUT_MS = 10_000;
const ReportSchema = z.object({ reportId: z.string().nullable() });

/**
 * Asks the browser service to save what a page shows and what led to it. The
 * run has already failed, so a failed report is logged and never thrown. Every
 * report passes here, so this is where the worker's own secrets are removed.
 */
export async function saveFailureReport(
  connection: PromotionBrowserConnection,
  tabId: string | undefined,
  targetId: string,
  reason: string,
): Promise<string | null> {
  if (tabId === undefined) return null;
  const redact = [connection.token, ...agentTaskSecretTokens(undefined)];
  try {
    const suffix = `/v1/tabs/${encodeURIComponent(tabId)}/report`;
    // A cancelled run still needs its evidence, so its signal is not used.
    const response = await requestPromotionBrowser(connection, suffix, {
      body: { reason: `${targetId}: ${redactSecrets(reason, redact)}` },
      signal: AbortSignal.timeout(REPORT_TIMEOUT_MS),
    });
    if (!response.ok) throw await browserHttpError(suffix, response);
    const { reportId } = ReportSchema.parse(await response.json());
    if (reportId !== null)
      jsonLog("info", "Saved a browser failure report", {
        targetId,
        reportId,
      });
    return reportId;
  } catch (error: unknown) {
    jsonLog("warning", "Browser failure report could not be saved", {
      targetId,
      detail: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

export type ReportingBrowser = {
  reportFailure: (reason: string) => Promise<string | null>;
};

/** Reports a page that failed its reader, before the reader closes it. */
export async function reportPageFailure(
  browser: ReportingBrowser,
  error: unknown,
): Promise<void> {
  await browser.reportFailure(
    error instanceof Error ? error.message : String(error),
  );
}

function withReportId(summary: string, reportId: string): string {
  return `${summary} [browser report ${reportId}]`;
}

/** Names a report of the open page in the error that ended a run. */
export async function nameFailureReport(
  browser: ReportingBrowser | undefined,
  error: unknown,
  redact: readonly (string | undefined)[],
): Promise<void> {
  if (browser === undefined || !(error instanceof Error)) return;
  const reportId = await browser.reportFailure(
    redactSecrets(error.message, redact),
  );
  if (reportId !== null) error.message = withReportId(error.message, reportId);
}

/** Names a report of the open page in the result of a blocked run. */
export async function reportBlockedRun(
  browser: ReportingBrowser,
  result: { status: string; summary: string },
): Promise<void> {
  if (result.status !== "blocked") return;
  const reportId = await browser.reportFailure(result.summary);
  if (reportId !== null)
    result.summary = withReportId(result.summary, reportId);
}
