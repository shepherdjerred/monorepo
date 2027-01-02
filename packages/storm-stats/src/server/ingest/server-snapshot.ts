import type { Database } from "bun:sqlite";
import type { ServerSnapshot } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { isAnalyticsExcludedUuid } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import type { ServerStateRow } from "@shepherdjerred/storm-stats/server/schema.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";
import { applyServerEconomySummary, replaceTownsDirectory } from "./domains.ts";
import { applyServerHealthSample } from "./health-samples.ts";

function isNewest(state: ServerStateRow, snap: ServerSnapshot): boolean {
  return (
    state.snapshot_captured_at === null ||
    state.snapshot_captured_at <= snap.capturedAt
  );
}

function storeOnlinePlayers(
  db: Database,
  state: ServerStateRow,
  snap: ServerSnapshot,
): void {
  const online = snap.onlinePlayers;
  if (online === null) return;
  // Peak and health-sample counts follow the shared analytics exclusion so
  // a real or virtual owner presence entry never inflates them. The stored
  // player list stays raw; read surfaces apply the same exclusion.
  const onlineCount = online.filter(
    (p) => !isAnalyticsExcludedUuid(p.uuid),
  ).length;

  db.query(
    `INSERT INTO online_peaks (pacific_day, peak_online)
     VALUES (?, ?)
     ON CONFLICT(pacific_day) DO UPDATE SET
       peak_online = MAX(online_peaks.peak_online, excluded.peak_online)`,
  ).run(toPacificDay(snap.capturedAt), onlineCount);

  const isNewPeak =
    onlineCount > state.peak_online_all_time ||
    (onlineCount > 0 &&
      onlineCount === state.peak_online_all_time &&
      state.peak_online_at === null);
  if (isNewPeak) {
    db.query(
      "UPDATE server_state SET peak_online_all_time = ?, peak_online_at = ? WHERE id = 1",
    ).run(onlineCount, snap.capturedAt);
  }

  // The capture time says how fresh the player list is, so it moves only with it.
  if (isNewest(state, snap)) {
    db.query(
      "UPDATE server_state SET snapshot_captured_at = ?, online_players_json = ? WHERE id = 1",
    ).run(snap.capturedAt, JSON.stringify(online));
  }
  if (snap.health !== null) {
    applyServerHealthSample(db, snap.capturedAt, onlineCount, snap.health);
  }
}

export function applyServerSnapshot(db: Database, snap: ServerSnapshot): void {
  const state = db
    .query<ServerStateRow, []>("SELECT * FROM server_state WHERE id = 1")
    .get();
  if (state === null) {
    return;
  }

  const newest = isNewest(state, snap);
  storeOnlinePlayers(db, state, snap);
  if (newest) {
    db.query("UPDATE server_state SET max_players = ? WHERE id = 1").run(
      snap.maxPlayers,
    );
    if (snap.towns !== null) {
      db.query("UPDATE server_state SET towns_json = ? WHERE id = 1").run(
        JSON.stringify(snap.towns),
      );
      replaceTownsDirectory(db, snap.towns);
    }
  }
  if (snap.economy !== null) {
    applyServerEconomySummary(db, snap.capturedAt, snap.economy, newest);
  }
}
