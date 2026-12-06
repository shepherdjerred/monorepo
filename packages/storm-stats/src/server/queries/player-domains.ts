import type { Database } from "bun:sqlite";
import type {
  PlayerArenaDetail,
  PlayerRwfDetail,
  PlayerVanillaStats,
} from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import type {
  AdvancementFeedItem,
  ArenaRunSummary,
  PlayerEconomyCard,
  PlayerMinigamesCard,
  PlayerProgressionCard,
  RwfMatchPlayerHistory,
  ShardUpgradeFeedItem,
} from "@shepherdjerred/storm-stats/shared/player-contract.ts";
import { mapCreativePlotRow } from "./economy.ts";
import { parseArenaRunMode } from "./minigames.ts";
import {
  parseAdvancementNamespace,
  parseAdvancementTab,
  parseShardOutcome,
} from "./progression-events.ts";
import { parseNumberRecordJson } from "@shepherdjerred/storm-stats/server/schema.ts";
import {
  parseSignedIntRecordJson,
  type CreativePlotRow,
  type PlayerArenaDetailRow,
  type PlayerBotBondRow,
  type PlayerProgressionRow,
  type PlayerRwfDetailRow,
  type PlayerRwfKitRow,
  type PlayerSurvivalArenaRow,
  type PlayerVanillaStatsRow,
  type PlayerWorldExtrasRow,
} from "@shepherdjerred/storm-stats/server/schema-domains.ts";

export type DirectoryDomainStats = {
  readonly advancementsCount: number;
  readonly questPoints: number;
  readonly blocksMined: number;
};

export function loadDirectoryDomainStatsMap(
  db: Database,
): ReadonlyMap<string, DirectoryDomainStats> {
  const map = new Map<
    string,
    { advancementsCount: number; questPoints: number; blocksMined: number }
  >();

  const progRows = db
    .query<
      {
        player_uuid: string;
        advancements_storm_count: number;
        advancements_vanilla_count: number;
        quest_points: number;
      },
      []
    >(
      `SELECT player_uuid, advancements_storm_count, advancements_vanilla_count, quest_points
       FROM player_progression`,
    )
    .all();
  for (const r of progRows) {
    map.set(r.player_uuid, {
      advancementsCount:
        r.advancements_storm_count + r.advancements_vanilla_count,
      questPoints: r.quest_points,
      blocksMined: 0,
    });
  }

  const vanillaRows = db
    .query<{ player_uuid: string; blocks_mined: number }, []>(
      "SELECT player_uuid, blocks_mined FROM player_vanilla_stats",
    )
    .all();
  for (const r of vanillaRows) {
    const existing = map.get(r.player_uuid);
    if (existing === undefined) {
      map.set(r.player_uuid, {
        advancementsCount: 0,
        questPoints: 0,
        blocksMined: r.blocks_mined,
      });
    } else {
      existing.blocksMined = r.blocks_mined;
    }
  }

  return map;
}

export function buildPlayerProgressionCard(
  db: Database,
  playerUuid: string,
): PlayerProgressionCard | null {
  const row = db
    .query<PlayerProgressionRow, [string]>(
      "SELECT * FROM player_progression WHERE player_uuid = ?",
    )
    .get(playerUuid);
  if (row === null) {
    return null;
  }

  const advRows = db
    .query<
      {
        event_id: string;
        occurred_at: string;
        player_uuid: string;
        player_name: string;
        advancement_key: string;
        namespace: string;
        tab: string;
        title: string;
      },
      [string]
    >(
      `SELECT event_id, occurred_at, player_uuid, player_name,
              advancement_key, namespace, tab, title
       FROM advancement_events
       WHERE player_uuid = ?
       ORDER BY occurred_at DESC
       LIMIT 20`,
    )
    .all(playerUuid);

  const shardRows = db
    .query<
      {
        event_id: string;
        occurred_at: string;
        player_uuid: string;
        player_name: string;
        item_material: string;
        from_tier: number;
        to_tier: number;
        outcome: string;
        shards_spent: number;
      },
      [string]
    >(
      `SELECT event_id, occurred_at, player_uuid, player_name,
              item_material, from_tier, to_tier, outcome, shards_spent
       FROM shard_events
       WHERE player_uuid = ?
       ORDER BY occurred_at DESC
       LIMIT 20`,
    )
    .all(playerUuid);

  const recentAdvancements: AdvancementFeedItem[] = advRows.map((r) => ({
    eventId: r.event_id,
    occurredAt: r.occurred_at,
    playerUuid: r.player_uuid,
    playerName: r.player_name,
    advancementKey: r.advancement_key,
    namespace: parseAdvancementNamespace(r.namespace),
    tab: parseAdvancementTab(r.tab),
    title: r.title,
  }));

  const recentShardUpgrades: ShardUpgradeFeedItem[] = shardRows.map((r) => ({
    eventId: r.event_id,
    occurredAt: r.occurred_at,
    playerUuid: r.player_uuid,
    playerName: r.player_name,
    itemMaterial: r.item_material,
    fromTier: r.from_tier,
    toTier: r.to_tier,
    outcome: parseShardOutcome(r.outcome),
    shardsSpent: r.shards_spent,
  }));

  return {
    skillXp: parseNumberRecordJson(row.skill_xp_json),
    primaryTrack: row.primary_track,
    highestStormTier: row.highest_storm_tier,
    discordLinked: row.discord_linked === 1,
    pvpOptIn: row.pvp_opt_in === 1,
    questPoints: row.quest_points,
    questCollections: row.quest_collections,
    questReputations: parseSignedIntRecordJson(row.quest_reputations_json),
    dailyBountiesCompleted: row.daily_bounties_completed,
    weeklyBountiesCompleted: row.weekly_bounties_completed,
    spellCastsTotal: row.spell_casts_total,
    spellsUnlocked: row.spells_unlocked,
    spellFociCount: row.spell_foci_count,
    spellCastBreakdown: parseNumberRecordJson(row.spell_cast_breakdown_json),
    advancementsStormCount: row.advancements_storm_count,
    advancementsVanillaCount: row.advancements_vanilla_count,
    advancementsByTab: parseNumberRecordJson(row.advancements_by_tab_json),
    highestMobLevelSlain: row.highest_mob_level_slain,
    recentAdvancements,
    recentShardUpgrades,
  };
}

export function buildPlayerVanillaStats(
  db: Database,
  playerUuid: string,
): PlayerVanillaStats | null {
  const r = db
    .query<PlayerVanillaStatsRow, [string]>(
      "SELECT * FROM player_vanilla_stats WHERE player_uuid = ?",
    )
    .get(playerUuid);
  if (r === null) {
    return null;
  }
  return {
    blocksMined: r.blocks_mined,
    oresMined: r.ores_mined,
    blocksPlaced: r.blocks_placed,
    itemsCrafted: r.items_crafted,
    distanceWalkCm: r.distance_walk_cm,
    distanceSprintCm: r.distance_sprint_cm,
    distanceBoatCm: r.distance_boat_cm,
    distanceElytraCm: r.distance_elytra_cm,
    distanceHorseCm: r.distance_horse_cm,
    damageDealt: r.damage_dealt,
    damageTaken: r.damage_taken,
    damageBlocked: r.damage_blocked,
    timeSinceDeathTicks: r.time_since_death_ticks,
    mobKillsVanilla: r.mob_kills_vanilla,
    bossesSlain: parseNumberRecordJson(r.bosses_slain_json),
    raidsWon: r.raids_won,
    fishCaught: r.fish_caught,
    animalsBred: r.animals_bred,
    villagerTrades: r.villager_trades,
    chestsOpened: r.chests_opened,
    playTicks: r.play_ticks,
  };
}

const ZERO_WORLD_EXTRAS: Omit<
  PlayerWorldExtrasRow,
  "player_uuid" | "captured_at"
> = {
  homes_count: 0,
  graves_created: 0,
  graves_recovered: 0,
  graves_expired: 0,
  deposit_banks_count: 0,
  chest_shops_owned: 0,
  market_parcels_owned: 0,
  stargate_count: 0,
};

export function buildPlayerEconomyCard(
  db: Database,
  playerUuid: string,
): PlayerEconomyCard {
  const extras =
    db
      .query<PlayerWorldExtrasRow, [string]>(
        "SELECT * FROM player_world_extras WHERE player_uuid = ?",
      )
      .get(playerUuid) ?? ZERO_WORLD_EXTRAS;

  const merchant = db
    .query<{ trades: number; revenue: number }, [string]>(
      "SELECT trades, revenue FROM shop_merchants WHERE uuid = ?",
    )
    .get(playerUuid) ?? { trades: 0, revenue: 0 };

  const plots = db
    .query<CreativePlotRow, [string]>(
      `SELECT * FROM creative_plots
       WHERE owner_uuid = ?
       ORDER BY COALESCE(avg_rating, 0) DESC, plot_x ASC, plot_z ASC`,
    )
    .all(playerUuid);

  return {
    chestShopsOwned: extras.chest_shops_owned,
    marketParcelsOwned: extras.market_parcels_owned,
    homesCount: extras.homes_count,
    gravesCreated: extras.graves_created,
    gravesRecovered: extras.graves_recovered,
    gravesExpired: extras.graves_expired,
    depositBanksCount: extras.deposit_banks_count,
    stargateCount: extras.stargate_count,
    merchantTrades: merchant.trades,
    merchantRevenue: merchant.revenue,
    creativePlots: plots.map((p) => mapCreativePlotRow(p)),
  };
}

export function buildPlayerMinigamesCard(
  db: Database,
  playerUuid: string,
): PlayerMinigamesCard {
  const rwfRow = db
    .query<PlayerRwfDetailRow, [string]>(
      "SELECT * FROM player_rwf_detail WHERE player_uuid = ?",
    )
    .get(playerUuid);

  let rwfDetail: PlayerRwfDetail | null = null;
  if (rwfRow !== null) {
    const kits = db
      .query<PlayerRwfKitRow, [string]>(
        `SELECT * FROM player_rwf_kits
         WHERE player_uuid = ?
         ORDER BY matches DESC, wins DESC, kit ASC`,
      )
      .all(playerUuid);
    const bonds = db
      .query<PlayerBotBondRow, [string]>(
        `SELECT * FROM player_bot_bonds
         WHERE player_uuid = ?
         ORDER BY level DESC, points DESC, bot_name ASC`,
      )
      .all(playerUuid);

    rwfDetail = {
      assists: rwfRow.assists,
      suicides: rwfRow.suicides,
      winStreak: rwfRow.win_streak,
      bestWinStreak: rwfRow.best_win_streak,
      bestKillstreak: rwfRow.best_killstreak,
      timeMs: rwfRow.time_ms,
      steaks: rwfRow.steaks,
      arms: rwfRow.arms,
      defuses: rwfRow.defuses,
      explosions: rwfRow.explosions,
      damageDealt: rwfRow.damage_dealt,
      shotsFired: rwfRow.shots_fired,
      shotsHit: rwfRow.shots_hit,
      kitsOwned: rwfRow.kits_owned,
      kitStats: kits.map((k) => ({
        kit: k.kit,
        matches: k.matches,
        wins: k.wins,
        losses: k.losses,
        kills: k.kills,
        assists: k.assists,
        deaths: k.deaths,
        bestStreak: k.best_streak,
        timeMs: k.time_ms,
      })),
      topBonds: bonds.map((b) => ({
        personalityId: b.personality_id,
        botName: b.bot_name,
        level: b.level,
        points: b.points,
        matchesTogether: b.matches_together,
        winsTogether: b.wins_together,
        matchesAgainst: b.matches_against,
        clutchSaves: b.clutch_saves,
        coObjectives: b.co_objectives,
      })),
    };
  }

  const rwfHistoryRows = db
    .query<
      {
        match_id: string;
        map_id: string;
        started_at: string;
        ended_at: string;
        duration_ms: number;
        winner_team: string | null;
        team: string;
        kit: string | null;
        outcome: string;
        kills: number;
        deaths: number;
        assists: number;
        damage_dealt: number;
        arms: number;
        defuses: number;
        credits_paid: number;
      },
      [string]
    >(
      `SELECT m.match_id, m.map_id, m.started_at, m.ended_at, m.duration_ms,
              m.winner_team, p.team, p.kit, p.outcome, p.kills, p.deaths,
              p.assists, p.damage_dealt, p.arms, p.defuses, p.credits_paid
       FROM rwf_match_players p
       JOIN rwf_matches m ON m.match_id = p.match_id
       WHERE p.player_uuid = ?
       ORDER BY m.ended_at DESC
       LIMIT 20`,
    )
    .all(playerUuid);

  const recentRwfMatches: RwfMatchPlayerHistory[] = rwfHistoryRows.map((r) => ({
    matchId: r.match_id,
    mapId: r.map_id,
    startedAt: r.started_at,
    endedAt: r.ended_at,
    durationMs: r.duration_ms,
    winnerTeam: r.winner_team,
    team: r.team,
    kit: r.kit,
    outcome: r.outcome,
    kills: r.kills,
    deaths: r.deaths,
    assists: r.assists,
    damageDealt: r.damage_dealt,
    arms: r.arms,
    defuses: r.defuses,
    creditsPaid: r.credits_paid,
  }));

  const arenaRow = db
    .query<PlayerArenaDetailRow, [string]>(
      "SELECT * FROM player_arena_detail WHERE player_uuid = ?",
    )
    .get(playerUuid);

  let arenaDetail: PlayerArenaDetail | null = null;
  if (arenaRow !== null) {
    const survivalRows = db
      .query<PlayerSurvivalArenaRow, [string]>(
        `SELECT * FROM player_survival_arena
         WHERE player_uuid = ?
         ORDER BY xp DESC, arena_id ASC`,
      )
      .all(playerUuid);
    arenaDetail = {
      runs: arenaRow.runs,
      victories: arenaRow.victories,
      vaultsClaimed: arenaRow.vaults_claimed,
      favoriteClass: arenaRow.favorite_class,
      survivalProgress: survivalRows.map((s) => ({
        arenaId: s.arena_id,
        runs: s.runs,
        xp: s.xp,
        bestEvent: s.best_event,
      })),
    };
  }

  const arenaHistoryRows = db
    .query<
      {
        run_id: string;
        arena_id: string;
        mode: string;
        started_at: string;
        ended_at: string;
        waves_cleared: number;
        victory: number;
        ominous_tier: number;
        arena_class: string | null;
        kills: number;
        deaths: number;
        crystals_earned: number;
        vaults_claimed: number;
        survival_xp: number;
      },
      [string]
    >(
      `SELECT r.run_id, r.arena_id, r.mode, r.started_at, r.ended_at,
              r.waves_cleared, r.victory, r.ominous_tier,
              p.arena_class, p.kills, p.deaths, p.crystals_earned,
              p.vaults_claimed, p.survival_xp
       FROM arena_run_players p
       JOIN arena_runs r ON r.run_id = p.run_id
       WHERE p.player_uuid = ?
       ORDER BY r.ended_at DESC
       LIMIT 20`,
    )
    .all(playerUuid);

  const recentArenaRuns: ArenaRunSummary[] = arenaHistoryRows.map((r) => ({
    runId: r.run_id,
    arenaId: r.arena_id,
    mode: parseArenaRunMode(r.mode),
    startedAt: r.started_at,
    endedAt: r.ended_at,
    wavesCleared: r.waves_cleared,
    victory: r.victory === 1,
    ominousTier: r.ominous_tier,
    arenaClass: r.arena_class,
    kills: r.kills,
    deaths: r.deaths,
    crystalsEarned: r.crystals_earned,
    vaultsClaimed: r.vaults_claimed,
    survivalXp: r.survival_xp,
  }));

  return {
    rwfDetail,
    recentRwfMatches,
    arenaDetail,
    recentArenaRuns,
  };
}
