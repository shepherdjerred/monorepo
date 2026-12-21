import {
  MergeStatusSchema,
  MergeWorkSchema,
} from "@shepherdjerred/ops-model/merge.ts";
import type { SQL } from "bun";
import { z } from "zod";
import { MergeError, waitSatisfied } from "./scheduler.ts";

const RowSchema = z.object({
  snapshot: MergeStatusSchema,
  position: z.int().positive().nullable(),
  claimed: MergeWorkSchema.shape.kind.nullable(),
});

export function fromRow(input: unknown) {
  const { snapshot, position, claimed } = RowSchema.parse(input);
  return { status: { ...snapshot, queuePosition: position }, claimed };
}

export async function load(sql: SQL, id: string) {
  const [row] = await sql<
    unknown[]
  >`SELECT * FROM merge_queue WHERE id = ${id}`;
  if (row === undefined) throw new MergeError("Batch not found", 404);
  return fromRow(row);
}

/** Subscribe before the read, then re-read authoritative state on wakeup. */
export async function waitForBatch(
  sql: SQL,
  id: string,
  after: number,
  aborted: AbortSignal,
) {
  const signal = AbortSignal.any([aborted, AbortSignal.timeout(10_000)]);
  const changed = Promise.withResolvers<boolean>();
  const wake = () => {
    changed.resolve(true);
  };
  signal.addEventListener("abort", wake, { once: true });
  const listener = await sql.listen("merge_changes", (raw) => {
    const [batch, value] = raw.split(":");
    if (batch === id && (value === "terminal" || Number(value) > after)) wake();
  });
  try {
    const { status } = await load(sql, id);
    if (waitSatisfied(status, after) || signal.aborted) return status;
    await changed.promise;
    const latest = await load(sql, id);
    return latest.status;
  } finally {
    signal.removeEventListener("abort", wake);
    await listener.unlisten();
  }
}

export async function readList(sql: SQL, needsAction: boolean) {
  const rows = await sql<unknown[]>`SELECT * FROM merge_queue
    WHERE NOT ${needsAction}::boolean OR (snapshot->>'needsAction')::boolean
    ORDER BY (snapshot->>'needsAction')::boolean DESC,
      (state IN ('landed','merged','cancelled')),
      position NULLS LAST, snapshot->>'updatedAt' DESC, id LIMIT 201`;
  return {
    items: rows.slice(0, 200).map((row) => fromRow(row).status),
    truncated: rows.length > 200,
  };
}
