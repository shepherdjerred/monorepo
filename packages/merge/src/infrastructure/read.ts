import {
  MergeStatusSchema,
  MergeWorkSchema,
  type MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import { SQL } from "bun";
import { z } from "zod";
import { MergeError, waitSatisfied } from "#src/domain/scheduler.ts";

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

type ChangeListener = (raw: string) => void;

async function safeCloseSql(sql: SQL | null): Promise<void> {
  if (sql === null) return;
  try {
    await sql.close();
  } catch (error: unknown) {
    // Ignore close errors during shutdown or failed reconnect, but log for visibility.
    console.warn(
      JSON.stringify({
        message: "merge_broker_sql_close_failed",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}

async function safeUnlisten(
  pending: Promise<{ unlisten: () => Promise<void> }> | null,
): Promise<void> {
  if (pending === null) return;
  try {
    const handle = await pending;
    await handle.unlisten();
  } catch (error: unknown) {
    // Ignore unlisten errors during shutdown, but log for visibility.
    console.warn(
      JSON.stringify({
        message: "merge_broker_unlisten_failed",
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }
}

/** Multiplexes PostgreSQL LISTEN merge_changes over a single dedicated
 * connection so concurrent operator waits cannot exhaust the write pool. */
export class MergeChangeBroker {
  private readonly listeners = new Set<ChangeListener>();
  private listenerSql: SQL | null = null;
  private activeListen: Promise<{ unlisten: () => Promise<void> }> | null =
    null;
  private closed = false;

  constructor(private readonly databaseUrl: string) {}

  private async openListener(): Promise<{ unlisten: () => Promise<void> }> {
    const sql = new SQL({ url: this.databaseUrl, max: 1 });
    this.listenerSql = sql;
    try {
      return await sql.listen("merge_changes", (raw) => {
        for (const listener of this.listeners) listener(raw);
      });
    } catch (error: unknown) {
      if (this.listenerSql === sql) {
        this.activeListen = null;
        this.listenerSql = null;
      }
      await safeCloseSql(sql);
      throw error;
    }
  }

  private ensureSubscribed(): Promise<{ unlisten: () => Promise<void> }> {
    if (this.activeListen !== null) return this.activeListen;
    const subscription = this.openListener();
    this.activeListen = subscription;
    return subscription;
  }

  async subscribe(listener: ChangeListener): Promise<() => void> {
    if (this.closed) throw new Error("Merge broker closed");
    this.listeners.add(listener);
    try {
      await this.ensureSubscribed();
    } catch (error: unknown) {
      this.listeners.delete(listener);
      throw error;
    }
    return () => {
      this.listeners.delete(listener);
    };
  }

  async close(): Promise<void> {
    this.closed = true;
    this.listeners.clear();
    const pending = this.activeListen;
    const sql = this.listenerSql;
    this.activeListen = null;
    this.listenerSql = null;
    await safeUnlisten(pending);
    await safeCloseSql(sql);
  }
}

export type WaitForBatchOptions = {
  id: string;
  after: number;
  aborted: AbortSignal;
  broker?: MergeChangeBroker;
};

/** Subscribe before the read, then re-read authoritative state on wakeup. */
export async function waitForBatch(sql: SQL, options: WaitForBatchOptions) {
  const { id, after, aborted, broker } = options;
  const signal = AbortSignal.any([aborted, AbortSignal.timeout(10_000)]);
  const changed = Promise.withResolvers<boolean>();
  const wake = () => {
    changed.resolve(true);
  };
  signal.addEventListener("abort", wake, { once: true });
  const onChange: ChangeListener = (raw) => {
    const [batch, value] = raw.split(":");
    if (batch === id && (value === "terminal" || Number(value) > after)) wake();
  };
  let unsubscribe: () => Promise<void> | void;
  if (broker === undefined) {
    const listener = await sql.listen("merge_changes", onChange);
    unsubscribe = () => listener.unlisten();
  } else {
    unsubscribe = await broker.subscribe(onChange);
  }
  try {
    const { status } = await load(sql, id);
    if (waitSatisfied(status, after) || signal.aborted) return status;
    await changed.promise;
    const latest = await load(sql, id);
    return latest.status;
  } finally {
    signal.removeEventListener("abort", wake);
    await unsubscribe();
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

export async function listPendingBotRebases(sql: SQL): Promise<MergeStatus[]> {
  const rows = await sql<unknown[]>`
    SELECT *, NULL::integer AS position FROM merge_batches
    WHERE state = 'needs-action'
      AND snapshot->'botRebasePending' IS NOT NULL
    ORDER BY id
    LIMIT 5`;
  return rows.map((row) => fromRow(row).status);
}
