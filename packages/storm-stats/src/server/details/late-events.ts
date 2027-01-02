import type { Database } from "bun:sqlite";
import type { IngestEvent } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { UNKNOWN_PLAYER_NAME } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { RESET_PLAYER_UUID } from "./clear-history.ts";
import { wasReset } from "./player-reset.ts";

type EventOf<T extends IngestEvent["type"]> = Extract<IngestEvent, { type: T }>;

const ONE_PLAYER_EVENTS: ReadonlySet<IngestEvent["type"]> = new Set([
  "session_started",
  "session_interval",
  "session_ended",
  "connection_bounce",
  "connection_diagnostic",
  "shard_upgrade",
  "advancement_unlocked",
  "world_change",
  "feature_action",
]);

function forgetFighters(
  db: Database,
  event: EventOf<"combat_event">,
): IngestEvent | null {
  const gone = (uuid: string | null) =>
    uuid !== null && wasReset(db, uuid, event.occurredAt);
  const killerGone = gone(event.killerUuid);
  const victimGone = gone(event.victimUuid);
  if (!killerGone && !victimGone) {
    return event;
  }
  const other = killerGone ? event.victimUuid : event.killerUuid;
  if (other === null || event.combatKind !== "pvp" || gone(other)) {
    return null;
  }
  // The session may be the forgotten player's.
  const othersSession = db
    .query("SELECT 1 FROM sessions WHERE session_id = ? AND player_uuid = ?")
    .get(event.sessionId, other);
  return {
    ...event,
    sessionId: othersSession === null ? null : event.sessionId,
    ...(killerGone
      ? { killerUuid: null, killerName: null }
      : { victimUuid: null, victimName: null }),
  };
}

function forgetPlayers<
  P extends { readonly uuid: string | null; readonly name: string },
>(db: Database, players: readonly P[], startedAt: string): P[] | null {
  const kept = players.map((player) =>
    player.uuid !== null && wasReset(db, player.uuid, startedAt)
      ? { ...player, uuid: RESET_PLAYER_UUID, name: UNKNOWN_PLAYER_NAME }
      : player,
  );
  const forgot = kept.some(({ uuid }) => uuid === RESET_PLAYER_UUID);
  const others = kept.some(
    ({ uuid }) => uuid !== null && uuid !== RESET_PLAYER_UUID,
  );
  return forgot && !others ? null : kept;
}

/**
 * What may still be stored of an event that arrived after a reset it predates:
 * all of it, the parts about other players, or nothing (null). Detail and staff
 * events have rules of their own.
 */
export function withoutResetPlayers(
  db: Database,
  event: IngestEvent,
): IngestEvent | null {
  if (event.type === "combat_event") {
    return forgetFighters(db, event);
  }
  if (event.type === "rwf_match_completed") {
    const players = forgetPlayers(db, event.players, event.startedAt);
    return players === null ? null : { ...event, players };
  }
  if (event.type === "arena_run_completed") {
    const players = forgetPlayers(db, event.players, event.startedAt);
    return players === null ? null : { ...event, players };
  }
  if (
    !ONE_PLAYER_EVENTS.has(event.type) ||
    !("playerUuid" in event) ||
    event.playerUuid === null
  ) {
    return event;
  }
  const at =
    event.type === "session_ended" ? event.startedAt : event.occurredAt;
  return wasReset(db, event.playerUuid, at) ? null : event;
}
