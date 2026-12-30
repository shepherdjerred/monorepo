import type { MediaAutomationContext } from "#automation/context.ts";
import { queueOperation, serializable } from "#automation/store.ts";

export const TORRENT_MAINTENANCE_CURSOR = "torrent:";

const TORRENT_MAINTENANCE_PAGE_SIZE = 20;

const TERMINAL_MAINTENANCE_STATUSES = new Set([
  "COMPLETED",
  "FAILED",
  "CANCELLED",
  "TERMINATED",
  "TIMED_OUT",
]);

/**
 * Ensures every owned, non-removed torrent has a live `maintain_torrent`
 * workflow regardless of its attempt state (`completed`, `rejected`,
 * `obsolete`, `rolled_back`, `failed`, etc.). Recovers workflows lost to
 * outages or expired Temporal retention without duplicating active ones.
 */
export async function sweepTorrentMaintenance(
  context: MediaAutomationContext,
  cursor: string | null,
) {
  const rawAfter =
    cursor === null ? null : cursor.slice(TORRENT_MAINTENANCE_CURSOR.length);
  const after = rawAfter === null || rawAfter === "" ? null : rawAfter;
  const page = await context.db.torrent.findMany({
    where: {
      owned: true,
      state: { not: "removed" },
      ...(after === null ? {} : { id: { gt: after } }),
    },
    orderBy: { id: "asc" },
    select: { id: true },
    take: TORRENT_MAINTENANCE_PAGE_SIZE + 1,
  });
  const rows = page.slice(0, TORRENT_MAINTENANCE_PAGE_SIZE);
  for (const torrent of rows) {
    await ensureTorrentMaintenance(context, torrent.id);
  }
  const last = rows.at(-1);
  return {
    processed: rows.length,
    nextCursor:
      last !== undefined && page.length > rows.length
        ? `${TORRENT_MAINTENANCE_CURSOR}${last.id}`
        : null,
  };
}

async function ensureTorrentMaintenance(
  context: MediaAutomationContext,
  torrentId: string,
): Promise<void> {
  const latest = await context.db.operation.findFirst({
    where: { targetId: torrentId, kind: "maintain_torrent" },
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    include: { outbox: true },
  });
  if (latest === null) {
    await queueMaintenance(context, torrentId, null);
    return;
  }
  if (latest.outbox?.dispatchedAt === null) return;
  const workflow = await context.describeWorkflow(
    `media-operation-${latest.id}`,
  );
  if (workflow !== null && !TERMINAL_MAINTENANCE_STATUSES.has(workflow.status))
    return;
  await queueMaintenance(context, torrentId, latest.id);
}

async function queueMaintenance(
  context: MediaAutomationContext,
  torrentId: string,
  previousOperationId: string | null,
): Promise<void> {
  await serializable(context.db, async (tx) => {
    const current = await tx.torrent.findUnique({
      where: { id: torrentId },
      select: { owned: true, state: true },
    });
    if (current === null || !current.owned || current.state === "removed")
      return;
    const currentLatest = await tx.operation.findFirst({
      where: { targetId: torrentId, kind: "maintain_torrent" },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: { id: true },
    });
    if ((currentLatest?.id ?? null) !== previousOperationId) return;
    const key =
      previousOperationId === null
        ? `seed:${torrentId}`
        : `seed-recover:${torrentId}:${previousOperationId}`;
    await queueOperation(tx, {
      key,
      kind: "maintain_torrent",
      targetId: torrentId,
      payload: { torrentId },
    });
  });
}
