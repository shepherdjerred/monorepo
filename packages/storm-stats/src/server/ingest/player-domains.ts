import type { Database } from "bun:sqlite";
import type {
  PlayerArenaDetailSnapshot,
  PlayerProgressionSnapshot,
  PlayerRwfDetailSnapshot,
  PlayerVanillaStats,
  PlayerWorldExtras,
} from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import type { PlayerGameplaySnapshot } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";

function isSnapshotStale(
  db: Database,
  table: string,
  playerUuid: string,
  capturedAt: string,
): boolean {
  const existing = db
    .query<{ captured_at: string }, [string]>(
      `SELECT captured_at FROM ${table} WHERE player_uuid = ?`,
    )
    .get(playerUuid);
  return existing !== null && existing.captured_at > capturedAt;
}

function upsertPlayerProgression(
  db: Database,
  playerUuid: string,
  capturedAt: string,
  prog: PlayerProgressionSnapshot,
): void {
  if (isSnapshotStale(db, "player_progression", playerUuid, capturedAt)) {
    return;
  }
  db.query(
    `INSERT OR REPLACE INTO player_progression (
      player_uuid, captured_at, skill_xp_json, primary_track, highest_storm_tier,
      discord_linked, pvp_opt_in, quest_points, quest_collections,
      quest_reputations_json, daily_bounties_completed, weekly_bounties_completed,
      spell_casts_total, spells_unlocked, spell_foci_count, spell_cast_breakdown_json,
      advancements_storm_count, advancements_vanilla_count, advancements_by_tab_json,
      highest_mob_level_slain
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    playerUuid,
    capturedAt,
    JSON.stringify(prog.skillXp),
    prog.primaryTrack,
    prog.highestStormTier,
    prog.discordLinked ? 1 : 0,
    prog.pvpOptIn ? 1 : 0,
    prog.questPoints,
    prog.questCollections,
    JSON.stringify(prog.questReputations),
    prog.dailyBountiesCompleted,
    prog.weeklyBountiesCompleted,
    prog.spellCastsTotal,
    prog.spellsUnlocked,
    prog.spellFociCount,
    JSON.stringify(prog.spellCastBreakdown),
    prog.advancementsStormCount,
    prog.advancementsVanillaCount,
    JSON.stringify(prog.advancementsByTab),
    prog.highestMobLevelSlain,
  );
}

function upsertPlayerRwfDetail(
  db: Database,
  playerUuid: string,
  capturedAt: string,
  rwf: PlayerRwfDetailSnapshot,
): void {
  if (isSnapshotStale(db, "player_rwf_detail", playerUuid, capturedAt)) {
    return;
  }
  db.query(
    `INSERT OR REPLACE INTO player_rwf_detail (
      player_uuid, captured_at, assists, suicides, win_streak, best_win_streak,
      best_killstreak, time_ms, steaks, arms, defuses, explosions,
      damage_dealt, shots_fired, shots_hit, kits_owned
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    playerUuid,
    capturedAt,
    rwf.assists,
    rwf.suicides,
    rwf.winStreak,
    rwf.bestWinStreak,
    rwf.bestKillstreak,
    rwf.timeMs,
    rwf.steaks,
    rwf.arms,
    rwf.defuses,
    rwf.explosions,
    rwf.damageDealt,
    rwf.shotsFired,
    rwf.shotsHit,
    rwf.kitsOwned,
  );

  db.query("DELETE FROM player_rwf_kits WHERE player_uuid = ?").run(playerUuid);
  const insertKit = db.query(
    `INSERT INTO player_rwf_kits (
      player_uuid, kit, matches, wins, losses, kills, assists, deaths, best_streak, time_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const k of rwf.kitStats) {
    insertKit.run(
      playerUuid,
      k.kit,
      k.matches,
      k.wins,
      k.losses,
      k.kills,
      k.assists,
      k.deaths,
      k.bestStreak,
      k.timeMs,
    );
  }

  db.query("DELETE FROM player_bot_bonds WHERE player_uuid = ?").run(
    playerUuid,
  );
  const insertBond = db.query(
    `INSERT INTO player_bot_bonds (
      player_uuid, personality_id, bot_name, level, points,
      matches_together, wins_together, matches_against, clutch_saves, co_objectives
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const b of rwf.topBonds) {
    insertBond.run(
      playerUuid,
      b.personalityId,
      b.botName,
      b.level,
      b.points,
      b.matchesTogether,
      b.winsTogether,
      b.matchesAgainst,
      b.clutchSaves,
      b.coObjectives,
    );
  }
}

function upsertPlayerArenaDetail(
  db: Database,
  playerUuid: string,
  capturedAt: string,
  arena: PlayerArenaDetailSnapshot,
): void {
  if (isSnapshotStale(db, "player_arena_detail", playerUuid, capturedAt)) {
    return;
  }
  db.query(
    `INSERT OR REPLACE INTO player_arena_detail (
      player_uuid, captured_at, runs, victories, vaults_claimed, favorite_class
    ) VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    playerUuid,
    capturedAt,
    arena.runs,
    arena.victories,
    arena.vaultsClaimed,
    arena.favoriteClass,
  );

  db.query("DELETE FROM player_survival_arena WHERE player_uuid = ?").run(
    playerUuid,
  );
  const insertSurvival = db.query(
    `INSERT INTO player_survival_arena (
      player_uuid, arena_id, runs, xp, best_event
    ) VALUES (?, ?, ?, ?, ?)`,
  );
  for (const s of arena.survivalProgress) {
    insertSurvival.run(playerUuid, s.arenaId, s.runs, s.xp, s.bestEvent);
  }
}

function upsertPlayerVanillaStats(
  db: Database,
  playerUuid: string,
  capturedAt: string,
  vanilla: PlayerVanillaStats,
): void {
  if (isSnapshotStale(db, "player_vanilla_stats", playerUuid, capturedAt)) {
    return;
  }
  db.query(
    `INSERT OR REPLACE INTO player_vanilla_stats (
      player_uuid, captured_at, blocks_mined, ores_mined, blocks_placed, items_crafted,
      distance_walk_cm, distance_sprint_cm, distance_boat_cm, distance_elytra_cm,
      distance_horse_cm, damage_dealt, damage_taken, damage_blocked,
      time_since_death_ticks, mob_kills_vanilla, bosses_slain_json,
      raids_won, fish_caught, animals_bred, villager_trades, chests_opened, play_ticks
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    playerUuid,
    capturedAt,
    vanilla.blocksMined,
    vanilla.oresMined,
    vanilla.blocksPlaced,
    vanilla.itemsCrafted,
    vanilla.distanceWalkCm,
    vanilla.distanceSprintCm,
    vanilla.distanceBoatCm,
    vanilla.distanceElytraCm,
    vanilla.distanceHorseCm,
    vanilla.damageDealt,
    vanilla.damageTaken,
    vanilla.damageBlocked,
    vanilla.timeSinceDeathTicks,
    vanilla.mobKillsVanilla,
    JSON.stringify(vanilla.bossesSlain),
    vanilla.raidsWon,
    vanilla.fishCaught,
    vanilla.animalsBred,
    vanilla.villagerTrades,
    vanilla.chestsOpened,
    vanilla.playTicks,
  );
}

function upsertPlayerWorldExtras(
  db: Database,
  playerUuid: string,
  capturedAt: string,
  extras: PlayerWorldExtras,
): void {
  if (isSnapshotStale(db, "player_world_extras", playerUuid, capturedAt)) {
    return;
  }
  db.query(
    `INSERT OR REPLACE INTO player_world_extras (
      player_uuid, captured_at, homes_count, graves_created, graves_recovered,
      graves_expired, deposit_banks_count, chest_shops_owned,
      market_parcels_owned, stargate_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    playerUuid,
    capturedAt,
    extras.homesCount,
    extras.gravesCreated,
    extras.gravesRecovered,
    extras.gravesExpired,
    extras.depositBanksCount,
    extras.chestShopsOwned,
    extras.marketParcelsOwned,
    extras.stargateCount,
  );
}

export function applyPlayerDomainSubSnapshots(
  db: Database,
  snap: PlayerGameplaySnapshot,
): void {
  if (snap.progression !== null) {
    upsertPlayerProgression(
      db,
      snap.playerUuid,
      snap.capturedAt,
      snap.progression,
    );
  }
  if (snap.rwfDetail !== null) {
    upsertPlayerRwfDetail(db, snap.playerUuid, snap.capturedAt, snap.rwfDetail);
  }
  if (snap.arenaDetail !== null) {
    upsertPlayerArenaDetail(
      db,
      snap.playerUuid,
      snap.capturedAt,
      snap.arenaDetail,
    );
  }
  if (snap.vanillaStats !== null) {
    upsertPlayerVanillaStats(
      db,
      snap.playerUuid,
      snap.capturedAt,
      snap.vanillaStats,
    );
  }
  if (snap.worldExtras !== null) {
    upsertPlayerWorldExtras(
      db,
      snap.playerUuid,
      snap.capturedAt,
      snap.worldExtras,
    );
  }
}
