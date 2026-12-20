import type { Database } from "bun:sqlite";
import type {
  DomainSnapshots,
  EconomySummarySnapshot,
  ServerHealthSnapshot,
  ShopMarketSnapshot,
  TownSummarySnapshot,
} from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import type { IngestEvent } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { ensurePlayerRow } from "./sessions.ts";
import { parseStoredHealthJson } from "@shepherdjerred/storm-stats/server/schema-domains.ts";
import { DAY_MS } from "@shepherdjerred/storm-stats/server/time.ts";

export function applyRwfMatchCompleted(
  db: Database,
  event: Extract<IngestEvent, { type: "rwf_match_completed" }>,
): void {
  db.query(
    `INSERT OR REPLACE INTO rwf_matches (
      match_id, event_id, occurred_at, map_id, started_at, ended_at,
      duration_ms, winner_team, end_reason, humans_count, bots_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    event.matchId,
    event.eventId,
    event.occurredAt,
    event.mapId,
    event.startedAt,
    event.endedAt,
    event.durationMs,
    event.winnerTeam,
    event.endReason,
    event.humansCount,
    event.botsCount,
  );

  db.query("DELETE FROM rwf_match_players WHERE match_id = ?").run(
    event.matchId,
  );
  const insertPlayer = db.query(
    `INSERT INTO rwf_match_players (
      match_id, player_uuid, player_name, team, kit, outcome,
      kills, deaths, assists, damage_dealt, damage_taken,
      arms, defuses, explosions, streaks_earned, ability_uses,
      shots_fired, shots_hit, steaks, time_alive_ms, credits_paid
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const p of event.players) {
    insertPlayer.run(
      event.matchId,
      p.uuid,
      p.name,
      p.team,
      p.kit,
      p.outcome,
      p.kills,
      p.deaths,
      p.assists,
      p.damageDealt,
      p.damageTaken,
      p.arms,
      p.defuses,
      p.explosions,
      p.streaksEarned,
      p.abilityUses,
      p.shotsFired,
      p.shotsHit,
      p.steaks,
      p.timeAliveMs,
      p.creditsPaid,
    );
  }
}

export function applyArenaRunCompleted(
  db: Database,
  event: Extract<IngestEvent, { type: "arena_run_completed" }>,
  touched: Set<string>,
): void {
  db.query(
    `INSERT OR REPLACE INTO arena_runs (
      run_id, event_id, occurred_at, arena_id, mode, started_at, ended_at,
      waves_cleared, victory, ominous_tier
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    event.runId,
    event.eventId,
    event.occurredAt,
    event.arenaId,
    event.mode,
    event.startedAt,
    event.endedAt,
    event.wavesCleared,
    event.victory ? 1 : 0,
    event.ominousTier,
  );

  db.query("DELETE FROM arena_run_players WHERE run_id = ?").run(event.runId);
  const insertPlayer = db.query(
    `INSERT INTO arena_run_players (
      run_id, player_uuid, player_name, arena_class,
      kills, deaths, crystals_earned, vaults_claimed, survival_xp
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const p of event.players) {
    touched.add(p.uuid);
    ensurePlayerRow(db, {
      uuid: p.uuid,
      name: p.name,
      seenAt: event.occurredAt,
    });
    insertPlayer.run(
      event.runId,
      p.uuid,
      p.name,
      p.arenaClass,
      p.kills,
      p.deaths,
      p.crystalsEarned,
      p.vaultsClaimed,
      p.survivalXp,
    );
  }
}

export function applyShardUpgrade(
  db: Database,
  event: Extract<IngestEvent, { type: "shard_upgrade" }>,
  touched: Set<string>,
): void {
  touched.add(event.playerUuid);
  ensurePlayerRow(db, {
    uuid: event.playerUuid,
    name: event.playerName,
    seenAt: event.occurredAt,
  });
  db.query(
    `INSERT INTO shard_events (
      event_id, occurred_at, player_uuid, player_name,
      item_material, from_tier, to_tier, outcome, shards_spent, world
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    event.eventId,
    event.occurredAt,
    event.playerUuid,
    event.playerName,
    event.itemMaterial,
    event.fromTier,
    event.toTier,
    event.outcome,
    event.shardsSpent,
    event.world,
  );
}

export function applyAdvancementUnlocked(
  db: Database,
  event: Extract<IngestEvent, { type: "advancement_unlocked" }>,
  touched: Set<string>,
): void {
  touched.add(event.playerUuid);
  ensurePlayerRow(db, {
    uuid: event.playerUuid,
    name: event.playerName,
    seenAt: event.occurredAt,
  });
  db.query(
    `INSERT INTO advancement_events (
      event_id, occurred_at, player_uuid, player_name,
      advancement_key, namespace, tab, title
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    event.eventId,
    event.occurredAt,
    event.playerUuid,
    event.playerName,
    event.advancementKey,
    event.namespace,
    event.tab,
    event.title,
  );
}

export function applyServerHealthSample(
  db: Database,
  capturedAt: string,
  onlinePlayersCount: number,
  health: ServerHealthSnapshot,
): void {
  let loadedChunks = 0;
  let entities = 0;
  for (const w of health.worlds) {
    loadedChunks += w.loadedChunks;
    entities += w.entities;
  }

  db.query(
    `INSERT OR REPLACE INTO server_health_samples (
      captured_at, tps_1m, tps_5m, tps_15m, mspt_avg, mspt_p95, mspt_max,
      heap_used_mb, heap_max_mb, loaded_chunks, entities, online_players,
      active_bots, active_rwf_matches, active_arena_runs,
      windmill_raining, windmill_thundering, moon_phase, worlds_json,
      simulation_level, simulation_distance, monster_cap, animal_cap
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    capturedAt,
    health.tps1m,
    health.tps5m,
    health.tps15m,
    health.msptAvg,
    health.msptP95,
    health.msptMax,
    health.heapUsedMb,
    health.heapMaxMb,
    loadedChunks,
    entities,
    onlinePlayersCount,
    health.activeBots,
    health.activeRwfMatches,
    health.activeArenaRuns,
    health.windmillRaining ? 1 : 0,
    health.windmillThundering ? 1 : 0,
    health.moonPhase,
    JSON.stringify(health.worlds),
    health.simulationLevel ?? null,
    health.simulationDistance ?? null,
    health.monsterCap ?? null,
    health.animalCap ?? null,
  );

  const maxRow = db
    .query<{ max_at: string | null }, []>(
      "SELECT MAX(captured_at) AS max_at FROM server_health_samples",
    )
    .get();
  if (maxRow !== null && maxRow.max_at !== null) {
    const cutoffIso = new Date(
      Date.parse(maxRow.max_at) - 30 * DAY_MS,
    ).toISOString();
    db.query("DELETE FROM server_health_samples WHERE captured_at < ?").run(
      cutoffIso,
    );
  }

  const stateRow = db
    .query<{ health_json: string | null }, []>(
      "SELECT health_json FROM server_state WHERE id = 1",
    )
    .get();
  const existingHealth = parseStoredHealthJson(stateRow?.health_json ?? null);
  if (existingHealth === null || existingHealth.capturedAt <= capturedAt) {
    db.query("UPDATE server_state SET health_json = ? WHERE id = 1").run(
      JSON.stringify({ ...health, capturedAt }),
    );
  }
}

export function applyServerEconomySummary(
  db: Database,
  economy: EconomySummarySnapshot,
  shouldReplaceState: boolean,
): void {
  const upsertFlow = db.query(
    `INSERT OR REPLACE INTO economy_daily_flows (
      day, reason, inflows, outflows, net
    ) VALUES (?, ?, ?, ?, ?)`,
  );
  for (const flow of economy.dailyFlows) {
    upsertFlow.run(
      flow.day,
      flow.reason,
      flow.inflows,
      flow.outflows,
      flow.net,
    );
  }

  if (shouldReplaceState) {
    db.query("UPDATE server_state SET economy_json = ? WHERE id = 1").run(
      JSON.stringify(economy),
    );
  } else {
    db.query(
      "UPDATE server_state SET economy_json = COALESCE(economy_json, ?) WHERE id = 1",
    ).run(JSON.stringify(economy));
  }
}

export function replaceTownsDirectory(
  db: Database,
  towns: readonly TownSummarySnapshot[],
): void {
  db.query("DELETE FROM towns_directory").run();
  const insertTown = db.query(
    `INSERT INTO towns_directory (
      name, members, claims, kind, governor_level, treasury,
      created_at, owner_name, home_world, home_x, home_z,
      active_leases, stargates
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const t of towns) {
    insertTown.run(
      t.name,
      t.members,
      t.claims,
      t.kind,
      t.governorLevel,
      t.treasury,
      t.createdAt,
      t.ownerName,
      t.homeWorld,
      t.homeX,
      t.homeZ,
      t.activeLeases,
      t.stargates,
    );
  }
}

function replaceShopMarket(
  db: Database,
  capturedAt: string,
  market: ShopMarketSnapshot,
): void {
  db.query(
    `INSERT OR REPLACE INTO shop_market_state (
      id, captured_at, window_days, active_chest_shops,
      total_trades, total_volume, top_items_json, top_merchants_json
    ) VALUES (1, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    capturedAt,
    market.windowDays,
    market.activeChestShops,
    market.totalTrades,
    market.totalVolume,
    JSON.stringify(market.topItems),
    JSON.stringify(market.topMerchants),
  );

  db.query("DELETE FROM shop_merchants").run();
  const insertMerchant = db.query(
    `INSERT INTO shop_merchants (
      uuid, name, shops_count, trades, revenue
    ) VALUES (?, ?, ?, ?, ?)`,
  );
  for (const m of market.topMerchants) {
    insertMerchant.run(m.uuid, m.name, m.shopsCount, m.trades, m.revenue);
  }
}

function replaceDomainTables(db: Database, snap: DomainSnapshots): void {
  if (snap.shopMarket !== null) {
    replaceShopMarket(db, snap.capturedAt, snap.shopMarket);
  }
  if (snap.creativePlots !== null) {
    db.query("DELETE FROM creative_plots").run();
    const insertPlot = db.query(
      `INSERT INTO creative_plots (
        plot_x, plot_z, owner_uuid, owner_name, name, description,
        biome, world_x, world_z, avg_rating, rating_count, trusted_count
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const p of snap.creativePlots) {
      insertPlot.run(
        p.plotX,
        p.plotZ,
        p.ownerUuid,
        p.ownerName,
        p.name,
        p.description,
        p.biome,
        p.worldX,
        p.worldZ,
        p.avgRating,
        p.ratingCount,
        p.trustedCount,
      );
    }
  }
  if (snap.stargateNetworks !== null) {
    db.query("DELETE FROM stargate_networks").run();
    const insertNet = db.query(
      `INSERT INTO stargate_networks (
        name, kind, owner_name, town_name, gate_count
      ) VALUES (?, ?, ?, ?, ?)`,
    );
    for (const n of snap.stargateNetworks) {
      insertNet.run(n.name, n.kind, n.ownerName, n.townName, n.gateCount);
    }
  }
  if (snap.rwfBots !== null) {
    db.query("DELETE FROM rwf_bots").run();
    const insertBot = db.query(
      `INSERT INTO rwf_bots (
        personality_id, display_name, matches, wins, kills, deaths,
        plants, defuses, mu, sigma
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const b of snap.rwfBots) {
      insertBot.run(
        b.personalityId,
        b.displayName,
        b.matches,
        b.wins,
        b.kills,
        b.deaths,
        b.plants,
        b.defuses,
        b.mu,
        b.sigma,
      );
    }
  }
  if (snap.rwfMaps !== null) {
    db.query("DELETE FROM rwf_map_stats").run();
    const insertMap = db.query(
      `INSERT INTO rwf_map_stats (
        map_id, matches, red_wins, blue_wins, draws,
        avg_duration_ms, total_kills, total_arms, total_defuses
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const m of snap.rwfMaps) {
      insertMap.run(
        m.mapId,
        m.matches,
        m.redWins,
        m.blueWins,
        m.draws,
        m.avgDurationMs,
        m.totalKills,
        m.totalArms,
        m.totalDefuses,
      );
    }
  }
}

export function applyDomainSnapshots(
  db: Database,
  snap: DomainSnapshots,
): void {
  const existing = db
    .query<{ domain_captured_at: string | null }, []>(
      "SELECT domain_captured_at FROM server_state WHERE id = 1",
    )
    .get();
  if (
    existing !== null &&
    existing.domain_captured_at !== null &&
    existing.domain_captured_at > snap.capturedAt
  ) {
    return;
  }

  db.query("UPDATE server_state SET domain_captured_at = ? WHERE id = 1").run(
    snap.capturedAt,
  );
  replaceDomainTables(db, snap);
}
