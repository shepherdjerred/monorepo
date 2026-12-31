import type { Database } from "bun:sqlite";
import { hasPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { loadEconomyHistory, publicFlows } from "./economy-history.ts";
import type { CreativePlotView } from "@shepherdjerred/storm-stats/shared/player-contract.ts";
import { loadSkinHashLookup, type SkinHashLookup } from "./skin-hashes.ts";
import {
  TownKindSchema,
  type EconomyFlowSnapshot,
  type StargateNetworkSnapshot,
  type TownKind,
  type TownSummarySnapshot,
} from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import type {
  EconomyOverviewResponse,
  ShopMarketView,
} from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import {
  loadServerState,
  parsePlayerHomeKind,
} from "@shepherdjerred/storm-stats/server/player-activity.ts";
import {
  parseTownsJson,
  type PlayerGameplayRow,
} from "@shepherdjerred/storm-stats/server/schema.ts";
import {
  parseShopItemsJson,
  parseShopMerchantsJson,
  parseStoredEconomyJson,
  type CreativePlotRow,
  type StargateNetworkRow,
  type TownDirectoryRow,
} from "@shepherdjerred/storm-stats/server/schema-domains.ts";

function parseTownKind(raw: string): TownKind {
  const parsed = TownKindSchema.safeParse(raw === "player" ? "town" : raw);
  return parsed.success ? parsed.data : "town";
}

export function loadTownsDirectory(db: Database): TownSummarySnapshot[] {
  const dirRows = db
    .query<TownDirectoryRow, []>(
      `SELECT * FROM towns_directory
       ORDER BY members DESC, claims DESC, name ASC`,
    )
    .all();

  if (dirRows.length > 0) {
    return dirRows.map((r) => ({
      name: r.name,
      members: r.members,
      claims: r.claims,
      kind: parseTownKind(r.kind),
      governorLevel: r.governor_level,
      treasury: r.treasury,
      createdAt: r.created_at,
      ownerName: r.owner_name,
      homeWorld: r.home_world,
      homeX: r.home_x,
      homeZ: r.home_z,
      activeLeases: r.active_leases,
      stargates: r.stargates,
    }));
  }

  const { row: state } = loadServerState(db);
  return parseTownsJson(state.towns_json).sort(
    (a, b) =>
      b.members - a.members ||
      b.claims - a.claims ||
      a.name.localeCompare(b.name),
  );
}

export function mapCreativePlotRow(
  r: CreativePlotRow,
  skinHashOf: SkinHashLookup,
): CreativePlotView {
  return {
    plotX: r.plot_x,
    plotZ: r.plot_z,
    ownerUuid: r.owner_uuid,
    ownerName: r.owner_name,
    name: r.name,
    description: r.description,
    biome: r.biome,
    worldX: r.world_x,
    worldZ: r.world_z,
    avgRating: r.avg_rating,
    ratingCount: r.rating_count,
    trustedCount: r.trusted_count,
    ownerSkinHash: skinHashOf(r.owner_uuid),
  };
}

function loadShopMarket(
  db: Database,
  fallbackActiveShops: number,
  skinHashOf: SkinHashLookup,
): ShopMarketView {
  const row = db
    .query<
      {
        window_days: number;
        active_chest_shops: number;
        total_trades: number;
        total_volume: number;
        top_items_json: string;
        top_merchants_json: string;
      },
      []
    >(
      `SELECT window_days, active_chest_shops, total_trades, total_volume,
              top_items_json, top_merchants_json
       FROM shop_market_state WHERE id = 1`,
    )
    .get();

  if (row === null) {
    return {
      windowDays: 30,
      activeChestShops: fallbackActiveShops,
      totalTrades: 0,
      totalVolume: 0,
      topItems: [],
      topMerchants: [],
    };
  }
  return {
    windowDays: row.window_days,
    activeChestShops: row.active_chest_shops,
    totalTrades: row.total_trades,
    totalVolume: row.total_volume,
    topItems: parseShopItemsJson(row.top_items_json),
    topMerchants: parseShopMerchantsJson(row.top_merchants_json)
      .filter((m) => hasPlayerName(m.name))
      .map((m) => ({ ...m, skinHash: skinHashOf(m.uuid) })),
  };
}

export function queryEconomyOverview(
  db: Database,
  nowIso: string,
): EconomyOverviewResponse {
  const { row: state } = loadServerState(db);
  const skinHashOf = loadSkinHashLookup(db);
  const storedEcon = parseStoredEconomyJson(state.economy_json);
  const towns = loadTownsDirectory(db);

  const gameplayRows = db
    .query<PlayerGameplayRow, []>("SELECT * FROM player_gameplay")
    .all();

  const sumPlayerCrystals = gameplayRows.reduce(
    (acc, r) => acc + r.crystals,
    0,
  );
  const sumRwfCredits = gameplayRows.reduce((acc, r) => acc + r.rwf_credits, 0);
  const sumTownTreasury = towns.reduce((acc, t) => acc + t.treasury, 0);

  const shopMarket = loadShopMarket(
    db,
    storedEcon?.activeChestShops ?? 0,
    skinHashOf,
  );

  const dailyFlows = db
    .query<EconomyFlowSnapshot, []>(
      `SELECT day, reason, inflows, outflows, net
       FROM economy_daily_flows
       ORDER BY day ASC, reason ASC`,
    )
    .all();

  const baltop = gameplayRows
    .filter((r) => hasPlayerName(r.player_name))
    .sort(
      (a, b) =>
        b.crystals - a.crystals ||
        b.rwf_credits - a.rwf_credits ||
        a.player_name.localeCompare(b.player_name),
    )
    .slice(0, 30)
    .map((r) => ({
      uuid: r.player_uuid,
      name: r.player_name,
      skinHash: skinHashOf(r.player_uuid),
      crystals: r.crystals,
      rwfCredits: r.rwf_credits,
      townName: r.town_name,
      townKind: parsePlayerHomeKind(r.town_kind),
    }));

  const networkRows = db
    .query<StargateNetworkRow, []>(
      `SELECT name, kind, owner_name, town_name, gate_count
       FROM stargate_networks
       -- Never private ones, so the gate total below leaves them out too.
       WHERE kind IN ('public', 'town')
       ORDER BY gate_count DESC, name ASC`,
    )
    .all();
  const stargateNetworks: StargateNetworkSnapshot[] = networkRows.map((r) => ({
    name: r.name,
    kind: r.kind,
    ownerName: r.owner_name,
    townName: r.town_name,
    gateCount: r.gate_count,
  }));

  const plotRows = db
    .query<CreativePlotRow, []>(
      `SELECT * FROM creative_plots
       ORDER BY COALESCE(avg_rating, 0) DESC, rating_count DESC, plot_x ASC, plot_z ASC`,
    )
    .all();
  const creativePlots = plotRows.map((r) => mapCreativePlotRow(r, skinHashOf));

  const totalTowns = towns.filter((t) => t.kind === "town").length;
  const campsInDirectory = towns.filter((t) => t.kind === "camp").length;
  const campsFromPlayers = new Set(
    gameplayRows
      .filter((r) => r.town_kind === "camp" && r.town_name !== null)
      .map((r) => r.town_name),
  ).size;
  const totalStargatesFromNetworks = stargateNetworks.reduce(
    (sum, n) => sum + n.gateCount,
    0,
  );
  const totalStargatesFromTowns = towns.reduce(
    (sum, t) => sum + t.stargates,
    0,
  );

  const resolvedActiveChestShops =
    shopMarket.activeChestShops > 0
      ? shopMarket.activeChestShops
      : (storedEcon?.activeChestShops ?? 0);

  return {
    generatedAt: nowIso,
    marketCapturedAt:
      db
        .query<{ captured_at: string }, []>(
          "SELECT captured_at FROM shop_market_state WHERE id = 1",
        )
        .get()?.captured_at ?? null,
    history: loadEconomyHistory(db, nowIso),
    supply: {
      totalPlayerCrystals: storedEcon?.totalPlayerCrystals ?? sumPlayerCrystals,
      totalTownCrystals: storedEcon?.totalTownCrystals ?? sumTownTreasury,
      totalRwfCredits: storedEcon?.totalRwfCredits ?? sumRwfCredits,
      activeChestShops: resolvedActiveChestShops,
      totalTowns,
      totalCamps: Math.max(campsInDirectory, campsFromPlayers),
      totalCreativePlots: creativePlots.length,
      totalStargates:
        totalStargatesFromNetworks > 0
          ? totalStargatesFromNetworks
          : totalStargatesFromTowns,
    },
    dailyFlows: publicFlows(dailyFlows),
    baltop,
    shopMarket: {
      ...shopMarket,
      activeChestShops: resolvedActiveChestShops,
    },
    towns,
    stargateNetworks,
    creativePlots,
  };
}
