/** What this folder's tests share: visits sent through the real ingest. */
import { afterEach, beforeEach } from "vitest";
import type { IngestBatch } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { StormStatsStore } from "@shepherdjerred/storm-stats/server/store.ts";

export function testDatabase(sentAt: Date) {
  let open = StormStatsStore.open(":memory:");
  beforeEach(() => {
    open = StormStatsStore.open(":memory:");
  });
  afterEach(() => {
    open.close();
  });
  const store = () => open;

  /** How SQLite would run a query. */
  function plan(sql: string, ...values: string[]): string {
    return store().read((db) =>
      db
        .query<{ detail: string }, string[]>(`EXPLAIN QUERY PLAN ${sql}`)
        .all(...values)
        .map(({ detail }) => detail)
        .join("\n"),
    );
  }

  /** What the game server sends. */
  function send(
    batch: Pick<Partial<IngestBatch>, "events" | "playerSnapshots">,
  ): void {
    store().ingestBatch({
      schemaVersion: 3,
      batchId: crypto.randomUUID(),
      serverName: "The Storm",
      sentAt: sentAt.toISOString(),
      events: [],
      playerSnapshots: [],
      serverSnapshot: null,
      domainSnapshots: null,
      ...batch,
    });
  }

  /** A visit of `hours` that ended at `endedAt`. */
  function visit(uuid: string, name: string, endedAt: string, hours = 1) {
    const playedMs = hours * 3_600_000;
    send({
      events: [
        {
          type: "session_ended",
          eventId: crypto.randomUUID(),
          occurredAt: endedAt,
          sessionId: crypto.randomUUID(),
          playerUuid: uuid,
          playerName: name,
          startedAt: new Date(Date.parse(endedAt) - playedMs).toISOString(),
          connectedMs: playedMs,
          activeMs: playedMs,
          endReason: "disconnect",
          pingMinMs: null,
          pingAvgMs: null,
          pingMaxMs: null,
        },
      ],
    });
  }

  /** A new player's visit. */
  function play(name: string, endedAt: string, hours = 1) {
    const uuid = crypto.randomUUID();
    visit(uuid, name, endedAt, hours);
    return { uuid, name };
  }

  return { store, plan, send, visit, play };
}
