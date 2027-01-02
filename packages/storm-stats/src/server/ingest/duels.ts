import type { Database } from "bun:sqlite";
import type {
  DuelEvent,
  DuelMoments,
  DuelSummary,
} from "@shepherdjerred/storm-stats/shared/ingest/duels.ts";
import { wasReset } from "#src/server/details/player-reset.ts";
import {
  isAnalyticsExcludedUuid,
  isCitizensNpcUuid,
} from "#src/server/hygiene.ts";
import { toPacificDay } from "#src/server/time.ts";

// Each arena's local coordinates have their origin at the gold block.
const SIZE = {
  "the-pit": [17, 15],
  "copper-gulch": [31, 23],
  "fort-ember": [45, 35],
} as const;
function bin(position: number, size: number, bins: number): number {
  return Math.max(
    0,
    Math.min(
      bins - 1,
      Math.floor(((position + Math.floor(size / 2)) * bins) / size),
    ),
  );
}
function hitsByPlayer(court: DuelSummary["court"], events: DuelMoments) {
  const [width, depth] = SIZE[court];
  const actors = new Map<string, number[]>();
  for (const { actor, kind, x, z } of events) {
    if (
      kind !== "hit" ||
      actor === undefined ||
      x === undefined ||
      z === undefined
    )
      continue;
    const cells = actors.get(actor) ?? Array.from({ length: 63 }, () => 0);
    const cell = bin(z, depth, 7) * 9 + bin(x, width, 9);
    cells[cell] = (cells[cell] ?? 0) + 1;
    actors.set(actor, cells);
  }
  return Array.from(actors, ([uuid, cells]) => ({ uuid, cells }));
}

export function applyDuel(db: Database, event: DuelEvent): void {
  const { events, ...summary } = event.match;
  if (
    summary.players.some(
      ({ uuid }) =>
        isCitizensNpcUuid(uuid) ||
        isAnalyticsExcludedUuid(uuid) ||
        wasReset(db, uuid, event.occurredAt),
    )
  )
    return;
  db.query(`INSERT INTO duel_matches(match_id,ended_at,pacific_day,summary,moments,breakdown)
    VALUES(?,?,?,?,?,?) ON CONFLICT(match_id) DO NOTHING`).run(
    event.eventId,
    event.occurredAt,
    toPacificDay(event.occurredAt),
    JSON.stringify(summary),
    JSON.stringify(events),
    JSON.stringify(hitsByPlayer(summary.court, events)),
  );
}
