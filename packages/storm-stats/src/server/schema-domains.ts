import { z } from "zod";
import {
  EconomySummarySnapshotSchema,
  ServerHealthSnapshotSchema,
  ShopMarketItemSnapshotSchema,
  ShopMerchantSnapshotSchema,
  WorldHealthSnapshotSchema,
  type EconomySummarySnapshot,
  type ShopMarketItemSnapshot,
  type ShopMerchantSnapshot,
  type WorldHealthSnapshot,
} from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import {
  SeasonalActiveEventSnapshotSchema,
  SeasonalUpcomingEventSnapshotSchema,
  type SeasonalActiveEventSnapshot,
  type SeasonalUpcomingEventSnapshot,
} from "@shepherdjerred/storm-stats/shared/ingest-seasonal-schemas.ts";

const SignedIntRecordSchema = z.record(z.string(), z.number().int());
const WorldHealthArraySchema = z.array(WorldHealthSnapshotSchema);
const ShopItemsArraySchema = z.array(ShopMarketItemSnapshotSchema);
const ShopMerchantsArraySchema = z.array(ShopMerchantSnapshotSchema);
const SeasonalActiveEventsArraySchema = z.array(
  SeasonalActiveEventSnapshotSchema,
);
const SeasonalUpcomingEventsArraySchema = z.array(
  SeasonalUpcomingEventSnapshotSchema,
);
const StoredHealthSchema = z.strictObject({
  ...ServerHealthSnapshotSchema.shape,
  capturedAt: z.string(),
});

export type StoredServerHealth = z.infer<typeof StoredHealthSchema>;

export function parseSignedIntRecordJson(raw: string): Record<string, number> {
  const parsed: unknown = JSON.parse(raw);
  return SignedIntRecordSchema.parse(parsed);
}

export function parseWorldHealthArrayJson(raw: string): WorldHealthSnapshot[] {
  const parsed: unknown = JSON.parse(raw);
  return WorldHealthArraySchema.parse(parsed);
}

export function parseShopItemsJson(raw: string): ShopMarketItemSnapshot[] {
  const parsed: unknown = JSON.parse(raw);
  return ShopItemsArraySchema.parse(parsed);
}

export function parseShopMerchantsJson(raw: string): ShopMerchantSnapshot[] {
  const parsed: unknown = JSON.parse(raw);
  return ShopMerchantsArraySchema.parse(parsed);
}

export function parseSeasonalActiveEventsJson(
  raw: string,
): SeasonalActiveEventSnapshot[] {
  const parsed: unknown = JSON.parse(raw);
  return SeasonalActiveEventsArraySchema.parse(parsed);
}

export function parseSeasonalUpcomingEventsJson(
  raw: string,
): SeasonalUpcomingEventSnapshot[] {
  const parsed: unknown = JSON.parse(raw);
  return SeasonalUpcomingEventsArraySchema.parse(parsed);
}

export function parseStoredHealthJson(
  raw: string | null,
): StoredServerHealth | null {
  if (raw === null) {
    return null;
  }
  const parsed: unknown = JSON.parse(raw);
  const checked = StoredHealthSchema.safeParse(parsed);
  return checked.success ? checked.data : null;
}

export function parseStoredEconomyJson(
  raw: string | null,
): EconomySummarySnapshot | null {
  if (raw === null) {
    return null;
  }
  const parsed: unknown = JSON.parse(raw);
  const checked = EconomySummarySnapshotSchema.safeParse(parsed);
  return checked.success ? checked.data : null;
}

export type PlayerProgressionRow = {
  readonly player_uuid: string;
  readonly captured_at: string;
  readonly skill_xp_json: string;
  readonly primary_track: string | null;
  readonly highest_storm_tier: number;
  readonly discord_linked: number;
  readonly pvp_opt_in: number;
  readonly quest_points: number;
  readonly quest_collections: number;
  readonly quest_reputations_json: string;
  readonly daily_bounties_completed: number;
  readonly weekly_bounties_completed: number;
  readonly spell_casts_total: number;
  readonly spells_unlocked: number;
  readonly spell_foci_count: number;
  readonly spell_cast_breakdown_json: string;
  readonly advancements_storm_count: number;
  readonly advancements_vanilla_count: number;
  readonly advancements_by_tab_json: string;
  readonly highest_mob_level_slain: number;
};

export type PlayerRwfDetailRow = {
  readonly player_uuid: string;
  readonly captured_at: string;
  readonly assists: number;
  readonly suicides: number;
  readonly win_streak: number;
  readonly best_win_streak: number;
  readonly best_killstreak: number;
  readonly time_ms: number;
  readonly steaks: number;
  readonly arms: number;
  readonly defuses: number;
  readonly explosions: number;
  readonly damage_dealt: number;
  readonly shots_fired: number;
  readonly shots_hit: number;
  readonly kits_owned: number;
};

export type PlayerRwfKitRow = {
  readonly player_uuid: string;
  readonly kit: string;
  readonly matches: number;
  readonly wins: number;
  readonly losses: number;
  readonly kills: number;
  readonly assists: number;
  readonly deaths: number;
  readonly best_streak: number;
  readonly time_ms: number;
};

export type PlayerBotBondRow = {
  readonly player_uuid: string;
  readonly personality_id: string;
  readonly bot_name: string;
  readonly level: number;
  readonly points: number;
  readonly matches_together: number;
  readonly wins_together: number;
  readonly matches_against: number;
  readonly clutch_saves: number;
  readonly co_objectives: number;
};

export type PlayerArenaDetailRow = {
  readonly player_uuid: string;
  readonly captured_at: string;
  readonly runs: number;
  readonly victories: number;
  readonly vaults_claimed: number;
  readonly favorite_class: string | null;
};

export type PlayerSurvivalArenaRow = {
  readonly player_uuid: string;
  readonly arena_id: string;
  readonly runs: number;
  readonly xp: number;
  readonly best_event: string | null;
};

export type PlayerVanillaStatsRow = {
  readonly player_uuid: string;
  readonly captured_at: string;
  readonly blocks_mined: number;
  readonly ores_mined: number;
  readonly blocks_placed: number;
  readonly items_crafted: number;
  readonly distance_walk_cm: number;
  readonly distance_sprint_cm: number;
  readonly distance_boat_cm: number;
  readonly distance_elytra_cm: number;
  readonly distance_horse_cm: number;
  readonly damage_dealt: number;
  readonly damage_taken: number;
  readonly damage_blocked: number;
  readonly time_since_death_ticks: number;
  readonly mob_kills_vanilla: number;
  readonly bosses_slain_json: string;
  readonly raids_won: number;
  readonly fish_caught: number;
  readonly animals_bred: number;
  readonly villager_trades: number;
  readonly chests_opened: number;
  readonly play_ticks: number;
};

export type PlayerWorldExtrasRow = {
  readonly player_uuid: string;
  readonly captured_at: string;
  readonly homes_count: number;
  readonly graves_created: number;
  readonly graves_recovered: number;
  readonly graves_expired: number;
  readonly deposit_banks_count: number;
  readonly chest_shops_owned: number;
  readonly market_parcels_owned: number;
  readonly stargate_count: number;
};

export type TownDirectoryRow = {
  readonly name: string;
  readonly members: number;
  readonly claims: number;
  readonly kind: string;
  readonly governor_level: number;
  readonly treasury: number;
  readonly created_at: string | null;
  readonly owner_name: string | null;
  readonly home_world: string | null;
  readonly home_x: number | null;
  readonly home_z: number | null;
  readonly active_leases: number;
  readonly stargates: number;
};

export type CreativePlotRow = {
  readonly plot_x: number;
  readonly plot_z: number;
  readonly owner_uuid: string;
  readonly owner_name: string;
  readonly name: string | null;
  readonly description: string | null;
  readonly biome: string | null;
  readonly world_x: number;
  readonly world_z: number;
  readonly avg_rating: number | null;
  readonly rating_count: number;
  readonly trusted_count: number;
};

export type StargateNetworkRow = {
  readonly name: string;
  readonly kind: string;
  readonly owner_name: string | null;
  readonly town_name: string | null;
  readonly gate_count: number;
};

export type SeasonalStateRow = {
  readonly id: number;
  readonly captured_at: string;
  readonly time_zone: string;
  readonly active_events_json: string;
  readonly upcoming_events_json: string;
};

export type RwfBotRow = {
  readonly personality_id: string;
  readonly display_name: string;
  readonly matches: number;
  readonly wins: number;
  readonly kills: number;
  readonly deaths: number;
  readonly plants: number;
  readonly defuses: number;
  readonly mu: number;
  readonly sigma: number;
};

export type RwfMapStatsRow = {
  readonly map_id: string;
  readonly matches: number;
  readonly red_wins: number;
  readonly blue_wins: number;
  readonly draws: number;
  readonly avg_duration_ms: number;
  readonly total_kills: number;
  readonly total_arms: number;
  readonly total_defuses: number;
};

export type ServerHealthSampleRow = {
  readonly captured_at: string;
  readonly tps_1m: number;
  readonly tps_5m: number;
  readonly tps_15m: number;
  readonly mspt_avg: number;
  readonly mspt_p95: number;
  readonly mspt_max: number;
  readonly heap_used_mb: number;
  readonly heap_max_mb: number;
  readonly loaded_chunks: number;
  readonly entities: number;
  readonly online_players: number;
  readonly active_bots: number;
  readonly active_rwf_matches: number;
  readonly active_arena_runs: number;
  readonly windmill_raining: number;
  readonly windmill_thundering: number;
  readonly moon_phase: number;
  readonly worlds_json: string;
  readonly simulation_level: number | null;
  readonly simulation_distance: number | null;
  readonly monster_cap: number | null;
  readonly animal_cap: number | null;
};
