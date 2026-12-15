import type { Database } from "bun:sqlite";
import type { IngestEvent } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { isCitizensNpcUuid } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import { UNKNOWN_PLAYER_NAME } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { ensurePlayerRow } from "./sessions.ts";

function applyCombatKiller(
  db: Database,
  event: Extract<IngestEvent, { type: "combat_event" }>,
  touched: Set<string>,
): void {
  if (event.killerUuid === null) {
    return;
  }
  touched.add(event.killerUuid);
  ensurePlayerRow(db, {
    uuid: event.killerUuid,
    name: event.killerName ?? UNKNOWN_PLAYER_NAME,
    seenAt: event.occurredAt,
  });
  if (event.combatKind === "pvp") {
    db.query("UPDATE players SET pvp_kills = pvp_kills + 1 WHERE uuid = ?").run(
      event.killerUuid,
    );
    if (event.sessionId !== null) {
      db.query(
        "UPDATE sessions SET pvp_kills = pvp_kills + 1 WHERE session_id = ? AND player_uuid = ?",
      ).run(event.sessionId, event.killerUuid);
    }
  } else if (event.combatKind === "pve_kill") {
    db.query("UPDATE players SET mob_kills = mob_kills + 1 WHERE uuid = ?").run(
      event.killerUuid,
    );
    if (event.sessionId !== null) {
      db.query(
        "UPDATE sessions SET mob_kills = mob_kills + 1 WHERE session_id = ? AND player_uuid = ?",
      ).run(event.sessionId, event.killerUuid);
    }
  }
}

function applyCombatVictim(
  db: Database,
  event: Extract<IngestEvent, { type: "combat_event" }>,
  touched: Set<string>,
): void {
  if (event.victimUuid === null) {
    return;
  }
  touched.add(event.victimUuid);
  ensurePlayerRow(db, {
    uuid: event.victimUuid,
    name: event.victimName ?? UNKNOWN_PLAYER_NAME,
    seenAt: event.occurredAt,
  });

  switch (event.combatKind) {
    case "pvp":
      db.query(
        "UPDATE players SET pvp_deaths = pvp_deaths + 1 WHERE uuid = ?",
      ).run(event.victimUuid);
      break;
    case "pve_death":
      db.query(
        "UPDATE players SET mob_deaths = mob_deaths + 1 WHERE uuid = ?",
      ).run(event.victimUuid);
      break;
    case "env_death":
      db.query(
        "UPDATE players SET env_deaths = env_deaths + 1 WHERE uuid = ?",
      ).run(event.victimUuid);
      break;
    case "pve_kill":
      break;
  }

  if (event.sessionId !== null) {
    const updated = db
      .query(
        "UPDATE sessions SET deaths = deaths + 1 WHERE session_id = ? AND player_uuid = ?",
      )
      .run(event.sessionId, event.victimUuid);
    if (updated.changes > 0) {
      return;
    }
  }
  db.query(
    `UPDATE sessions SET deaths = deaths + 1
     WHERE session_id = (
       SELECT session_id FROM sessions
       WHERE player_uuid = ? AND ongoing = 1
       ORDER BY started_at DESC LIMIT 1
     )`,
  ).run(event.victimUuid);
}

export function applyCombatEvent(
  db: Database,
  event: Extract<IngestEvent, { type: "combat_event" }>,
  touched: Set<string>,
): void {
  if (
    isCitizensNpcUuid(event.killerUuid) ||
    isCitizensNpcUuid(event.victimUuid)
  ) {
    return;
  }
  db.query(
    `INSERT INTO combat_events (
      event_id, occurred_at, session_id, combat_kind,
      killer_uuid, killer_name, victim_uuid, victim_name,
      mob_type, weapon, world, mob_level
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    event.eventId,
    event.occurredAt,
    event.sessionId,
    event.combatKind,
    event.killerUuid,
    event.killerName,
    event.victimUuid,
    event.victimName,
    event.mobType,
    event.weapon,
    event.world,
    event.mobLevel,
  );
  applyCombatKiller(db, event, touched);
  applyCombatVictim(db, event, touched);
}
