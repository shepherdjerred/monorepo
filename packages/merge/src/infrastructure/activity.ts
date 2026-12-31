import { Temporal } from "@js-temporal/polyfill";
import type { SQL } from "bun";
import { z } from "zod";
import { MergeStatusSchema } from "@shepherdjerred/ops-model/merge.ts";
import { MergeActivitySchema } from "@shepherdjerred/ops-model/merge-activity.ts";
import {
  MergeTrainStatusSchema,
  MergeTrainEvidenceSchema,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { standaloneRuns, trainRuns } from "#src/domain/activity-runs.ts";
import { fromRow, readList } from "./read.ts";
import { readTrainList } from "./train-store.ts";

const history = z.object({
  event: z.string(),
  at: z.date().transform((date) => date.toISOString()),
});
const trainEvent = history.extend({
  snapshot: MergeTrainStatusSchema,
  evidence: MergeTrainEvidenceSchema.nullable(),
});
const batchEvent = history.extend({ snapshot: MergeStatusSchema });

// Keep the latest evidence from each polling loop. The first receipt time
// remains the start of main checks even when its CI URL arrives later.
async function readTrainRuns(
  sql: SQL,
  ids: string[],
  batch: string | undefined,
) {
  if (ids.length === 0) return [];
  const events = await sql<unknown[]>`
 SELECT * FROM (
 SELECT DISTINCT ON (train_id,attempt,event,snapshot->>'state')
 train_id,revision,snapshot,event,
 CASE WHEN event = 'landed' THEN min(recorded_at) OVER (
   PARTITION BY train_id,attempt,event,snapshot->>'state'
 ) ELSE recorded_at END AS at,evidence FROM merge_train_events
 WHERE (train_id IN ${sql(ids)} OR train_id IN
 (SELECT train_id FROM merge_train_members WHERE batch_id=${batch ?? null}))
 AND event NOT IN ('claim-verify','claim-cleanup','cleaned','yielded-slot')
 AND (event <> 'claim-reconcile' OR snapshot->>'state' = 'unknown')
 ORDER BY train_id,attempt,event,snapshot->>'state',revision DESC
 ) AS history ORDER BY train_id,revision`;
  return trainRuns(events.map((e) => trainEvent.parse(e)));
}

async function readBatchRuns(sql: SQL, ids: string[]) {
  if (ids.length === 0) return [];
  const rows = await sql<unknown[]>`
 SELECT * FROM (
 SELECT DISTINCT ON (batch_id,attempt,event,snapshot->>'state')
 batch_id,revision,snapshot,event,recorded_at AS at FROM merge_events
 WHERE batch_id IN ${sql(ids)}
 ORDER BY batch_id,attempt,event,snapshot->>'state',revision
 ) AS history ORDER BY batch_id,revision`;
  return standaloneRuns(rows.map((e) => batchEvent.parse(e)));
}

export async function readActivity(
  database: SQL,
  maxParallelTrains: number,
  batch?: string,
) {
  return database.begin(async (sql) => {
    await sql`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ, READ ONLY`;
    const asOf = Temporal.Now.instant().toString();
    const batches = await readList(sql, false);
    const trains = await readTrainList(sql);
    if (batch !== undefined && !batches.items.some((b) => b.id === batch)) {
      const [row] = await sql<
        unknown[]
      >`SELECT * FROM merge_queue WHERE id=${batch}`;
      if (row !== undefined) batches.items.push(fromRow(row).status);
    }
    const ids = new Set(trains.items.map((t) => t.id));
    for (const b of batches.items)
      if (b.trainId !== undefined) ids.add(b.trainId);
    const combined = await readTrainRuns(sql, [...ids], batch);
    const alone = await readBatchRuns(
      sql,
      batches.items.map((b) => b.id),
    );
    const runs = [...alone, ...combined].toSorted(
      (a, b) =>
        Date.parse(a.startedAt) - Date.parse(b.startedAt) ||
        a.key.localeCompare(b.key),
    );
    return MergeActivitySchema.parse({
      batches,
      trains,
      runs,
      asOf,
      maxParallelTrains,
    });
  });
}
