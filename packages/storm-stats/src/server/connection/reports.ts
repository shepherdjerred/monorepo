import type { Database } from "bun:sqlite";
import {
  connectionReportCode,
  ConnectionReportSchema,
  type ConnectionDiagnosticEvent,
  type ConnectionReport,
} from "@shepherdjerred/storm-stats/shared/connection-diagnostics.ts";
import { DAY_MS } from "@shepherdjerred/storm-stats/server/time.ts";

export function initializeConnectionDiagnostics(db: Database): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS connection_diagnostics (
      event_id TEXT PRIMARY KEY NOT NULL,
      code TEXT NOT NULL,
      occurred_at TEXT NOT NULL,
      player_uuid TEXT NOT NULL,
      session_id TEXT NOT NULL,
      player_name TEXT NOT NULL,
      samples_json TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_connection_diagnostics_time
      ON connection_diagnostics(occurred_at);
    CREATE INDEX IF NOT EXISTS idx_connection_diagnostics_code
      ON connection_diagnostics(code);
    CREATE INDEX IF NOT EXISTS idx_connection_diagnostics_player
      ON connection_diagnostics(player_uuid, occurred_at);
  `);
}

function cutoff(now: Date): string {
  return new Date(now.getTime() - 7 * DAY_MS).toISOString();
}

export function pruneConnectionDiagnostics(db: Database, now: Date): void {
  db.run("DELETE FROM connection_diagnostics WHERE occurred_at < ?", [
    cutoff(now),
  ]);
}

export function storeConnectionDiagnostic(
  db: Database,
  event: ConnectionDiagnosticEvent,
): void {
  db.run(
    `INSERT OR IGNORE INTO connection_diagnostics
       (event_id, code, occurred_at, player_uuid, session_id, player_name, samples_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      event.eventId,
      connectionReportCode(event.eventId),
      new Date(event.occurredAt).toISOString(),
      event.playerUuid,
      event.sessionId,
      event.playerName,
      JSON.stringify(event.samples),
    ],
  );
}

type ReportSummary = Omit<ConnectionReport, "samples">;

export function listConnectionReports(
  db: Database,
  now: Date,
): ReportSummary[] {
  return db
    .query<ReportSummary, [string]>(
      `SELECT code, occurred_at AS occurredAt, player_name AS playerName
     FROM connection_diagnostics WHERE occurred_at >= ?
     ORDER BY occurred_at DESC, event_id DESC LIMIT 25`,
    )
    .all(cutoff(now));
}

export function loadConnectionReport(
  db: Database,
  code: string,
  now: Date,
): ConnectionReport | null {
  const rows = db
    .query<ReportSummary & { samplesJson: string }, [string, string]>(
      `SELECT code, occurred_at AS occurredAt, player_name AS playerName, samples_json AS samplesJson
     FROM connection_diagnostics WHERE code = ? AND occurred_at >= ? LIMIT 2`,
    )
    .all(code, cutoff(now));
  const row = rows.length === 1 ? rows[0] : undefined;
  if (row === undefined) return null;
  const { samplesJson, ...summary } = row;
  const samples: unknown = JSON.parse(samplesJson);
  return ConnectionReportSchema.parse({ ...summary, samples });
}

export function loadOwnerReportCode(
  db: Database,
  playerUuid: string,
  sessionId: string,
  now: Date,
): string | null {
  return (
    db
      .query<{ code: string }, [string, string, string]>(
        `SELECT code FROM connection_diagnostics
     WHERE player_uuid = ? AND session_id = ? AND occurred_at >= ?
     ORDER BY occurred_at DESC, event_id DESC LIMIT 1`,
      )
      .get(playerUuid, sessionId, cutoff(now))?.code ?? null
  );
}
