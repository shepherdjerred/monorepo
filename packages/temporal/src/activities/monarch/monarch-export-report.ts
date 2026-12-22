import { ApplicationFailure } from "@temporalio/common";
import type { ActivityReportInput } from "#activities/reports/report-delivery.ts";

export const MONARCH_AUTH_EXPIRED_ERROR_TYPE = "MonarchAuthExpiredError";

export type MonarchExportResult = {
  readonly startedAt: string;
  readonly completedAt: string;
  readonly durationSeconds: number;
  readonly status: "snapshotted" | "unchanged";
  readonly snapshotId: string;
  readonly contentDigest: string;
  readonly accountCount: number;
  readonly transactionCount: number;
  readonly balanceRowCount: number;
  readonly totalUploadedBytes: number;
  readonly sessionExpiresAt: number | null;
};

function isAuthExpiredFailure(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; current !== undefined && depth < 6; depth += 1) {
    if (
      current instanceof ApplicationFailure &&
      current.type === MONARCH_AUTH_EXPIRED_ERROR_TYPE
    ) {
      return true;
    }
    if (
      current instanceof Error &&
      (current.name === MONARCH_AUTH_EXPIRED_ERROR_TYPE ||
        current.message.includes(MONARCH_AUTH_EXPIRED_ERROR_TYPE))
    ) {
      return true;
    }
    current = current instanceof Error ? current.cause : undefined;
  }
  return false;
}

function formatExpiryNote(sessionExpiresAt: number | null): string {
  if (sessionExpiresAt === null) {
    return "session cookie expiry unknown";
  }
  return `session expires ${new Date(sessionExpiresAt * 1000).toISOString().slice(0, 10)}`;
}

export function buildMonarchExportReport(
  result: MonarchExportResult,
): ActivityReportInput {
  const verdict = result.status === "snapshotted" ? "changed" : "clear";
  const excerpt = [
    `Status: ${result.status}`,
    `Snapshot: ${result.snapshotId}`,
    `Transactions: ${String(result.transactionCount)}`,
    `Accounts: ${String(result.accountCount)}`,
    `Balance rows: ${String(result.balanceRowCount)}`,
    `Uploaded: ${String(result.totalUploadedBytes)} bytes`,
    `Digest: ${result.contentDigest.slice(0, 12)}`,
    `Duration: ${result.durationSeconds.toFixed(1)}s`,
    `Auth: ${formatExpiryNote(result.sessionExpiresAt)}`,
  ].join(" | ");

  return {
    reportType: "monarch-export",
    title: "Daily Monarch Money data export",
    scheduleId: "monarch-export-daily",
    startedAt: result.startedAt,
    execution: "complete",
    verdict,
    headline:
      result.status === "snapshotted"
        ? `Archived Monarch snapshot ${result.snapshotId} (${String(result.transactionCount)} transactions, ${String(result.balanceRowCount)} balance rows across ${String(result.accountCount)} accounts).`
        : `Monarch data unchanged since snapshot ${result.snapshotId} (${String(result.transactionCount)} transactions, ${String(result.balanceRowCount)} balance rows verified).`,
    checks: [
      {
        id: "monarch-api-export",
        label: "Monarch transactions and account balances export",
        required: true,
        status: "passed",
        summary: `Exported ${String(result.transactionCount)} transactions and ${String(result.balanceRowCount)} balance rows across ${String(result.accountCount)} accounts (${formatExpiryNote(result.sessionExpiresAt)}).`,
        evidenceReceiptIds: ["monarch-export-run"],
      },
      {
        id: "seaweedfs-snapshot",
        label: "SeaweedFS monarch-exports archive",
        required: true,
        status: "passed",
        summary:
          result.status === "snapshotted"
            ? `Uploaded ${String(result.totalUploadedBytes)} bytes to snapshots/${result.snapshotId}/ and updated latest.json.`
            : `Digest ${result.contentDigest.slice(0, 12)} unchanged; refreshed latest.json verification timestamp.`,
        evidenceReceiptIds: ["monarch-export-run"],
      },
    ],
    evidence: [
      {
        id: "monarch-export-run",
        source: "monarch-export-daily activity",
        observedAt: result.completedAt,
        status: "success",
        excerpt,
      },
    ],
    findings: [],
    limitations: [],
    actions: [],
    provenance: {
      source: "Monarch Money API + SeaweedFS S3 monarch-exports",
      windowStart: result.startedAt,
      windowEnd: result.completedAt,
    },
  };
}

export function buildMonarchExportFailureReport(
  startedAt: string,
  error: unknown,
): ActivityReportInput {
  const authExpired = isAuthExpiredFailure(error);
  const message = error instanceof Error ? error.message : String(error);
  const observedAt = new Date().toISOString();

  return {
    reportType: "monarch-export",
    title: "Daily Monarch Money data export",
    scheduleId: "monarch-export-daily",
    startedAt,
    execution: "failed",
    verdict: authExpired ? "attention" : "inconclusive",
    headline: authExpired
      ? "Monarch Money session expired — refresh 1Password session."
      : "Daily Monarch Money data export failed before completion.",
    checks: [
      {
        id: "monarch-export-execution",
        label: "Daily Monarch export execution",
        required: true,
        status: "failed",
        summary: message.slice(0, 500),
        evidenceReceiptIds: ["monarch-export-failure"],
      },
    ],
    evidence: [
      {
        id: "monarch-export-failure",
        source: "monarch-export-daily workflow",
        observedAt,
        status: "failure",
        excerpt: message.slice(0, 2000),
      },
    ],
    findings: authExpired
      ? [
          {
            id: "monarch-session-expired",
            severity: "warning",
            summary: "Monarch Money session cookies expired",
            detail: message.slice(0, 500),
            evidenceReceiptIds: ["monarch-export-failure"],
          },
        ]
      : [],
    limitations: [
      authExpired
        ? "Monarch Money rejected the stored browser session cookies."
        : "The Monarch export activity did not complete cleanly.",
    ],
    actions: authExpired
      ? [
          "Run `bun run --cwd packages/monarch login:sync` on a workstation to capture a fresh browser session and update the `temporal-monarch-session` 1Password item (the worker auto-restarts).",
        ]
      : [
          "Inspect temporal-monarch-worker logs, Monarch API reachability, and SeaweedFS monarch-exports bucket access.",
        ],
    provenance: {
      source: "monarch-export-daily workflow",
    },
  };
}
