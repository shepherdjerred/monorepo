import type { Database } from "bun:sqlite";
import {
  pruneConnectionDiagnostics,
  storeConnectionDiagnostic,
} from "@shepherdjerred/storm-stats/server/connection/reports.ts";
import type { IngestBatchAck } from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  IngestBatchSchema,
  type IngestBatch,
  type IngestEvent,
  type PlayerGameplaySnapshot,
  type ServerSnapshot,
} from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import {
  isAnalyticsExcludedUuid,
  isCitizensNpcUuid,
} from "@shepherdjerred/storm-stats/server/hygiene.ts";
import {
  applyAdvancementUnlocked,
  applyDomainSnapshots,
  applyRwfMatchCompleted,
  applyServerEconomySummary,
  applyShardUpgrade,
  replaceTownsDirectory,
} from "./domains.ts";
import { recordSkillLevels } from "@shepherdjerred/storm-stats/server/details/daily.ts";
import { applyDetailEvent } from "@shepherdjerred/storm-stats/server/details/ingest.ts";
import { withoutResetPlayers } from "@shepherdjerred/storm-stats/server/details/late-events.ts";
import { snapshotsToStore } from "@shepherdjerred/storm-stats/server/details/player-reset.ts";
import { applyArenaRunCompleted } from "./arena-runs.ts";
import { applyDuel } from "./duels.ts";
import { applyGameCounters } from "./game-counters.ts";
import { applyServerHealthSample } from "./health-samples.ts";
import {
  applyCrystalBalance,
  applyFeatureAction,
  applyInsightsSnapshot,
} from "./insights.ts";
import {
  applyPlayerDomainSubSnapshots,
  upsertPlayerJourney,
} from "./player-domains.ts";
import {
  applySessionEnded,
  applySessionInterval,
  applySessionStarted,
  ensurePlayerRow,
  lowerFirstSeen,
} from "./sessions.ts";
import type { ServerStateRow } from "@shepherdjerred/storm-stats/server/schema.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";
import { applyCombatEvent } from "./combat.ts";
import { applyConnectionBounce } from "./connection-bounce.ts";
import { applyStaffEvent } from "./staff.ts";
import { applyProtectionDenials, applyWorldChange } from "./travel.ts";

function applyPlayerSnapshot(db: Database, snap: PlayerGameplaySnapshot): void {
  applyCrystalBalance(db, snap);
  recordSkillLevels(db, snap);
  const existing = db
    .query<
      {
        captured_at: string;
        tracks_json: string;
        quests_completed: number;
      },
      [string]
    >(
      "SELECT captured_at, tracks_json, quests_completed FROM player_gameplay WHERE player_uuid = ?",
    )
    .get(snap.playerUuid);
  if (existing !== null && existing.captured_at > snap.capturedAt) {
    // Journey timestamps only move earlier, so an out-of-order snapshot can
    // still lower them; the players row exists because player_gameplay does.
    upsertPlayerJourney(db, snap.playerUuid, snap.capturedAt, snap.journey);
    lowerFirstSeen(db, snap.playerUuid, snap.firstPlayedAt);
    return;
  }

  ensurePlayerRow(db, {
    uuid: snap.playerUuid,
    name: snap.playerName,
    seenAt: snap.capturedAt,
    ...(snap.firstPlayedAt == null ? {} : { firstSeenAt: snap.firstPlayedAt }),
  });
  db.query(
    `UPDATE players
     SET nickname = ?,
         primary_group = ?,
         skin_texture_hash = COALESCE(?, skin_texture_hash)
     WHERE uuid = ?`,
  ).run(
    snap.nickname,
    snap.primaryGroup,
    // Only a non-null hash updates: absent (old plugin build) and null (no
    // custom skin known right now) must not erase a hash we already know.
    snap.skinTextureHash ?? null,
    snap.playerUuid,
  );
  const tracksJson =
    snap.tracks === null
      ? (existing?.tracks_json ?? "{}")
      : JSON.stringify(snap.tracks);
  const questsCompleted =
    snap.questsCompleted ?? existing?.quests_completed ?? 0;

  db.query(
    `INSERT INTO player_gameplay (
      player_uuid, player_name, captured_at, crystals, rwf_credits,
      town_name, town_kind, town_role, town_claims, power_level,
      top_skill, top_skill_level, skills_json, tracks_json,
      quests_completed, arena_waves_json,
      rwf_matches, rwf_wins, rwf_losses, rwf_kills, rwf_deaths
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(player_uuid) DO UPDATE SET
      player_name = excluded.player_name,
      captured_at = excluded.captured_at,
      crystals = excluded.crystals,
      rwf_credits = excluded.rwf_credits,
      town_name = excluded.town_name,
      town_kind = excluded.town_kind,
      town_role = excluded.town_role,
      town_claims = excluded.town_claims,
      power_level = excluded.power_level,
      top_skill = excluded.top_skill,
      top_skill_level = excluded.top_skill_level,
      skills_json = excluded.skills_json,
      tracks_json = excluded.tracks_json,
      quests_completed = excluded.quests_completed,
      arena_waves_json = excluded.arena_waves_json,
      rwf_matches = excluded.rwf_matches,
      rwf_wins = excluded.rwf_wins,
      rwf_losses = excluded.rwf_losses,
      rwf_kills = excluded.rwf_kills,
      rwf_deaths = excluded.rwf_deaths`,
  ).run(
    snap.playerUuid,
    snap.playerName,
    snap.capturedAt,
    snap.crystals,
    snap.rwfCredits,
    snap.townName,
    snap.townKind,
    snap.townRole,
    snap.townClaims,
    snap.powerLevel,
    snap.topSkill,
    snap.topSkillLevel,
    JSON.stringify(snap.skills),
    tracksJson,
    questsCompleted,
    JSON.stringify(snap.arenaBestWaves),
    snap.rwfMatches,
    snap.rwfWins,
    snap.rwfLosses,
    snap.rwfKills,
    snap.rwfDeaths,
  );

  applyPlayerDomainSubSnapshots(db, snap);
}

function applyServerSnapshot(db: Database, snap: ServerSnapshot): void {
  // Peak and health-sample counts follow the shared analytics exclusion so
  // a real or virtual owner presence entry never inflates them. The stored
  // player list stays raw; read surfaces apply the same exclusion.
  const onlineCount = snap.onlinePlayers.filter(
    (p) => !isAnalyticsExcludedUuid(p.uuid),
  ).length;
  const pacificDay = toPacificDay(snap.capturedAt);

  db.query(
    `INSERT INTO online_peaks (pacific_day, peak_online)
     VALUES (?, ?)
     ON CONFLICT(pacific_day) DO UPDATE SET
       peak_online = MAX(online_peaks.peak_online, excluded.peak_online)`,
  ).run(pacificDay, onlineCount);

  const state = db
    .query<ServerStateRow, []>("SELECT * FROM server_state WHERE id = 1")
    .get();
  if (state === null) {
    return;
  }

  const isNewPeak =
    onlineCount > state.peak_online_all_time ||
    (onlineCount > 0 &&
      onlineCount === state.peak_online_all_time &&
      state.peak_online_at === null);
  const peakCount = isNewPeak ? onlineCount : state.peak_online_all_time;
  const peakAt = isNewPeak ? snap.capturedAt : state.peak_online_at;

  const shouldReplaceSnapshot =
    state.snapshot_captured_at === null ||
    state.snapshot_captured_at <= snap.capturedAt;

  db.query(
    `UPDATE server_state
     SET snapshot_captured_at = ?,
         max_players = ?,
         online_players_json = ?,
         towns_json = ?,
         peak_online_all_time = ?,
         peak_online_at = ?
     WHERE id = 1`,
  ).run(
    shouldReplaceSnapshot ? snap.capturedAt : state.snapshot_captured_at,
    shouldReplaceSnapshot ? snap.maxPlayers : state.max_players,
    shouldReplaceSnapshot
      ? JSON.stringify(snap.onlinePlayers)
      : state.online_players_json,
    shouldReplaceSnapshot ? JSON.stringify(snap.towns) : state.towns_json,
    peakCount,
    peakAt,
  );

  if (shouldReplaceSnapshot) {
    replaceTownsDirectory(db, snap.towns);
  }
  if (snap.health !== null) {
    applyServerHealthSample(db, snap.capturedAt, onlineCount, snap.health);
  }
  if (snap.economy !== null) {
    applyServerEconomySummary(
      db,
      snap.capturedAt,
      snap.economy,
      shouldReplaceSnapshot,
    );
  }
}

function dispatchIngestEvent(
  db: Database,
  event: IngestEvent,
  touchedPlayers: Set<string>,
): void {
  if (event.type === "combat_event") {
    applyCombatEvent(db, event, touchedPlayers);
    return;
  }
  if (event.type === "rwf_match_completed") {
    applyRwfMatchCompleted(db, event);
    return;
  }
  if (event.type === "duel_match_completed") {
    applyDuel(db, event);
    return;
  }
  if (event.type === "arena_run_completed") {
    applyArenaRunCompleted(db, event, touchedPlayers);
    return;
  }
  if (event.type === "protection_denials") {
    applyProtectionDenials(db, event);
    return;
  }
  if (event.type === "game_counters") {
    applyGameCounters(db, event);
    return;
  }
  if (event.type === "insights_snapshot") {
    applyInsightsSnapshot(db, event);
    return;
  }
  if (event.type === "feature_action") {
    applyFeatureAction(db, event);
    return;
  }
  if (event.type === "player_reset" || !("playerUuid" in event)) {
    applyDetailEvent(db, event);
    return;
  }
  if (isCitizensNpcUuid(event.playerUuid)) {
    return;
  }
  if (event.type === "connection_diagnostic") {
    storeConnectionDiagnostic(db, event);
    return;
  }
  dispatchPlayerEvent(db, event, touchedPlayers);
}

function dispatchPlayerEvent(
  db: Database,
  event: Exclude<
    Extract<IngestEvent, { playerUuid: string | null }>,
    {
      type:
        | "combat_event"
        | "rwf_match_completed"
        | "arena_run_completed"
        | "protection_denials"
        | "game_counters"
        | "insights_snapshot"
        | "feature_action"
        | "connection_diagnostic"
        | "player_reset";
    }
  >,
  touchedPlayers: Set<string>,
): void {
  switch (event.type) {
    case "staff_mining":
    case "staff_standing":
    case "staff_standing_reset":
    case "staff_mining_reset":
    case "staff_evidence_chunk":
    case "staff_moderation_chunk":
    case "staff_safety_reset":
    case "staff_evidence":
    case "staff_moderation":
    case "staff_moderation_reset":
      applyStaffEvent(db, event);
      break;
    case "session_started":
      touchedPlayers.add(event.playerUuid);
      applySessionStarted(db, event);
      break;
    case "session_interval":
      touchedPlayers.add(event.playerUuid);
      applySessionInterval(db, event);
      break;
    case "session_ended":
      touchedPlayers.add(event.playerUuid);
      applySessionEnded(db, event);
      break;
    case "connection_bounce":
      applyConnectionBounce(db, event, touchedPlayers);
      break;
    case "shard_upgrade":
      applyShardUpgrade(db, event, touchedPlayers);
      break;
    case "advancement_unlocked":
      applyAdvancementUnlocked(db, event, touchedPlayers);
      break;
    case "world_change":
      applyWorldChange(db, event);
      break;
  }
}

export function ingestBatchInTransaction(
  db: Database,
  rawBatch: IngestBatch,
): IngestBatchAck {
  const normalizedBatch = IngestBatchSchema.parse(rawBatch);
  const runTx = db.transaction((b: IngestBatch): IngestBatchAck => {
    db.query(
      `UPDATE server_state
       SET server_name = ?,
           last_ingest_at = CASE
             WHEN last_ingest_at IS NULL OR last_ingest_at < ? THEN ?
             ELSE last_ingest_at
           END
       WHERE id = 1`,
    ).run(b.serverName, b.sentAt, b.sentAt);

    let acceptedEvents = 0;
    let duplicateEvents = 0;
    const touchedPlayers = new Set<string>();

    const insertProcessed = db.query(
      "INSERT OR IGNORE INTO processed_events (event_id, event_type, occurred_at) VALUES (?, ?, ?)",
    );

    for (const event of b.events) {
      const inserted = insertProcessed.run(
        event.eventId,
        event.type,
        event.occurredAt,
      );
      if (inserted.changes === 0) {
        duplicateEvents += 1;
        continue;
      }
      acceptedEvents += 1;
      const kept = withoutResetPlayers(db, event);
      if (kept !== null) dispatchIngestEvent(db, kept, touchedPlayers);
    }

    for (const snap of snapshotsToStore(db, b.playerSnapshots)) {
      touchedPlayers.add(snap.playerUuid);
      applyPlayerSnapshot(db, snap);
    }

    if (b.serverSnapshot !== null) {
      applyServerSnapshot(db, b.serverSnapshot);
    }

    if (b.domainSnapshots !== null) {
      applyDomainSnapshots(db, b.domainSnapshots);
    }

    pruneConnectionDiagnostics(db, new Date());

    return {
      acceptedEvents,
      duplicateEvents,
      updatedPlayers: touchedPlayers.size,
    };
  });

  return runTx(normalizedBatch);
}
