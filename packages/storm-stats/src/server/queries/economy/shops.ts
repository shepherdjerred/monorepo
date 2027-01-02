import type { Database } from "bun:sqlite";
import type {
  EconomyShopsResponse,
  Shop,
} from "@shepherdjerred/storm-stats/shared/next/economy/shops.ts";
import { topPlayers } from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { sinceStatsStart } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import { loadSkinHashLookup } from "@shepherdjerred/storm-stats/server/queries/skin-hashes.ts";
import { loadSettlements } from "@shepherdjerred/storm-stats/server/queries/towns/settlements.ts";
import { DAY_MS } from "@shepherdjerred/storm-stats/server/time.ts";

const WINDOW_DAYS = 30;
const BUSIEST = 10;

type Listing = EconomyShopsResponse["listings"][number];

type ListingRow = {
  shopId: number;
  ownerKind: string;
  ownerUuid: string | null;
  ownerName: string;
  material: string;
  special: number;
  quantity: number;
  buyPrice: number | null;
  sellPrice: number | null;
  stock: number | null;
};

/** The players among the owners that may be named, by UUID. */
function listedOwners(db: Database) {
  const rows = db
    .query<{ uuid: string; name: string }, []>(
      `SELECT uuid, name FROM players
       WHERE uuid IN (SELECT owner_uuid FROM shop_listings
                      WHERE owner_kind = 'player')`,
    )
    .all();
  return new Map(
    topPlayers(db, rows, rows.length).map((row) => [row.uuid, row.name]),
  );
}

/**
 * Player and town shops whose owner the site names. The server's own shops are
 * not player shops, and an unnamed or uncounted owner's shop is left out.
 */
function loadListings(db: Database): Listing[] {
  const players = listedOwners(db);
  const towns = new Set(loadSettlements(db).map(({ summary }) => summary.name));
  const skinHashOf = loadSkinHashLookup(db);
  const ownerOf = (row: ListingRow): Shop["owner"] | null => {
    if (row.ownerKind === "town")
      return towns.has(row.ownerName)
        ? { kind: "town", name: row.ownerName }
        : null;
    if (row.ownerKind !== "player" || row.ownerUuid === null) return null;
    const uuid = row.ownerUuid;
    const name = players.get(uuid);
    return name === undefined
      ? null
      : { kind: "player", uuid, name, skinHash: skinHashOf(uuid) };
  };
  return db
    .query<ListingRow, []>(
      `SELECT shop_id AS shopId, owner_kind AS ownerKind,
              owner_uuid AS ownerUuid, owner_name AS ownerName, material,
              special, quantity, buy_price AS buyPrice,
              sell_price AS sellPrice, stock
       FROM shop_listings ORDER BY shop_id`,
    )
    .all()
    .flatMap((row) => {
      const owner = ownerOf(row);
      return owner === null
        ? []
        : [
            {
              shopId: row.shopId,
              owner,
              material: row.material.toLowerCase().replace(/^minecraft:/u, ""),
              special: row.special === 1,
              quantity: row.quantity,
              buyPrice: row.buyPrice,
              sellPrice: row.sellPrice,
              stock: row.stock,
            },
          ];
    });
}

const unitPrice = ({ buyPrice, quantity }: Listing) =>
  buyPrice === null ? Number.MAX_SAFE_INTEGER : buyPrice / quantity;

export function loadEconomyShops(
  db: Database,
  now: Date,
): EconomyShopsResponse {
  const listings = loadListings(db);
  const byId = new Map(listings.map((listing) => [listing.shopId, listing]));
  const busiest = db
    .query<
      { shopId: number; trades: number; crystals: number },
      [string, string]
    >(
      `SELECT shop_id AS shopId, COUNT(*) AS trades, SUM(price) AS crystals
       FROM shop_trades
       WHERE source = 'chest' AND shop_id IS NOT NULL
         AND ${sinceStatsStart("occurred_at")}
         AND occurred_at >= ? AND occurred_at <= ?
       GROUP BY shop_id`,
    )
    .all(
      new Date(now.getTime() - WINDOW_DAYS * DAY_MS).toISOString(),
      now.toISOString(),
    )
    .flatMap(({ shopId, trades, crystals }) => {
      const shop = byId.get(shopId);
      return shop === undefined
        ? []
        : [
            {
              shopId,
              owner: shop.owner,
              material: shop.material,
              special: shop.special,
              trades,
              crystals,
            },
          ];
    })
    // A tie goes to the owner's name, as on Leaderboards, then the shop.
    .toSorted(
      (a, b) =>
        b.trades - a.trades ||
        b.crystals - a.crystals ||
        a.owner.name.localeCompare(b.owner.name) ||
        a.shopId - b.shopId,
    )
    .slice(0, BUSIEST);
  return {
    windowDays: WINDOW_DAYS,
    busiest,
    listings: listings.toSorted(
      (a, b) =>
        a.material.localeCompare(b.material) ||
        unitPrice(a) - unitPrice(b) ||
        a.shopId - b.shopId,
    ),
  };
}
