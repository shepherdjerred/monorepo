import { createHash } from "node:crypto";
import { z } from "zod";
import type { MediaAutomationContext } from "#automation/context.ts";

export const CATALOG_RECOVERY_CURSOR = "catalog-recovery:";

/** Spread periodic movie refreshes over 15 one-minute outbox ticks. */
export function catalogRefreshAvailableAt(mediaId: string) {
  const slot =
    createHash("sha256").update(mediaId).digest().readUInt32BE() % 15;
  return new Date(Date.now() + slot * 60_000);
}

const failed = new Set(["FAILED", "TIMED_OUT", "CANCELLED", "TERMINATED"]);

/** Recover failed pre-checkpoint Workflows and interrupted final status writes.
 * Never infer a terminal state from elapsed time or an expired history. */
export async function sweepCatalogReceipts(
  context: MediaAutomationContext,
  cursor: string | null,
) {
  const rawAfter =
    cursor === null ? null : cursor.slice(CATALOG_RECOVERY_CURSOR.length);
  const after =
    rawAfter === null || rawAfter === "" || rawAfter === "start"
      ? null
      : z.uuid().parse(rawAfter);
  const page = await context.db.operation.findMany({
    where: {
      kind: "refresh_catalog",
      status: "queued",
      outbox: { kind: "refresh_catalog", dispatchedAt: { not: null } },
      ...(after === null ? {} : { id: { gt: after } }),
    },
    orderBy: { id: "asc" },
    select: { id: true },
    take: 9,
  });
  const rows = page.slice(0, 8);
  for (const row of rows) {
    const outcome = await context.describeWorkflow(`media-operation-${row.id}`);
    if (outcome === null || !failed.has(outcome.status)) continue;
    const patch = JSON.stringify({
      reason: "catalog_workflow_failed",
      terminalStatus: outcome.status,
      runId: outcome.runId,
    });
    await context.db.$executeRaw`
      UPDATE "Operation" SET status='failed'::"OperationStatus",
        result=COALESCE(result, '{}'::jsonb) || ${patch}::jsonb,
        "updatedAt"=NOW()
      WHERE id=${row.id} AND kind='refresh_catalog' AND status='queued'::"OperationStatus"
    `;
  }
  const last = rows.at(-1);
  return {
    processed: rows.length,
    nextCursor:
      last !== undefined && page.length > rows.length
        ? `${CATALOG_RECOVERY_CURSOR}${last.id}`
        : null,
  };
}
