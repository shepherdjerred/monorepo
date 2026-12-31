/** Made-up chest shops and their trades. */
import type { IngestEvent } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { DAY_MS, HOUR_MS } from "@shepherdjerred/storm-stats/server/time.ts";
import { DEMO_PLAYERS, deterministicUuid, playerUuidFor } from "./profiles.ts";

/** Owner (a demo player's place, or a town), item, lot, prices and trades. */
const SHOPS = [
  [1, "oak_log", 16, 12, null, 14],
  [2, "iron_ingot", 8, 40, 24, 11],
  ["Altaria", "bread", 16, 10, null, 9],
  [3, "torch", 32, 8, null, 7],
  [4, "cobblestone", 64, null, 6, 6],
  [2, "diamond", 1, 90, 60, 4],
  [5, "glass", 32, 18, null, 3],
  [6, "leather", 8, null, 16, 2],
  [3, "coal", 16, 14, 8, 2],
  [1, "apple", 8, 6, null, 1],
  [4, "redstone", 32, 30, null, 1],
  [5, "gunpowder", 8, 36, 20, 0],
] as const;

function demoPlayer(place: number) {
  const player = DEMO_PLAYERS[place];
  if (player === undefined) throw new Error(`No demo player ${String(place)}`);
  return player;
}

export function buildDemoShopEvents(
  nowMs: number,
  nextEventId: () => string,
): IngestEvent[] {
  const listings = SHOPS.map(
    ([owner, material, quantity, buyPrice, sellPrice], index) => {
      const player = demoPlayer(typeof owner === "number" ? owner : 0);
      const town = typeof owner === "string" ? owner : null;
      return {
        shopId: index + 1,
        ownerKind: town === null ? ("player" as const) : ("town" as const),
        ownerUuid: town === null ? playerUuidFor(player.index) : null,
        ownerName: town ?? player.name,
        material,
        special: false,
        quantity,
        buyPrice,
        sellPrice,
        stock: (index * 37) % 190,
      };
    },
  );
  let tradeId = 9000;
  const trades = SHOPS.flatMap(
    ([, material, quantity, buyPrice, sellPrice, count], index) =>
      Array.from({ length: count }, (_, turn) => {
        tradeId += 1;
        return {
          tradeId,
          occurredAt: new Date(
            nowMs - ((turn * 2 + index) % 27) * DAY_MS - HOUR_MS,
          ).toISOString(),
          customerUuid: deterministicUuid("57040000", 7),
          ownerUuid: listings[index]?.ownerUuid ?? null,
          source: "chest" as const,
          direction: buyPrice === null ? ("sell" as const) : ("buy" as const),
          material,
          quantity,
          price: buyPrice ?? sellPrice,
          shopId: index + 1,
        };
      }),
  );
  const occurredAt = new Date(nowMs).toISOString();
  return [
    { type: "shop_listings", eventId: nextEventId(), occurredAt, listings },
    {
      type: "insights_snapshot",
      eventId: nextEventId(),
      occurredAt,
      friendships: null,
      trades,
      moreTrades: false,
    },
  ];
}
