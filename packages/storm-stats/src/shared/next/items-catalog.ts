import content from "./items-content.json";

// What the server's own files say about prices: what its shops charge and pay,
// and what quests pay for deliveries. `server/queries/items/content.ts` writes
// `items-content.json`, and its test holds the file to the plugin's config.

export type ShopOffer = {
  readonly shop: string;
  readonly quantity: number;
  /** What a player pays the shop for `quantity`, if it sells the item. */
  readonly buy: number | null;
  /** What the shop pays a player for `quantity`, if it buys the item. */
  readonly sell: number | null;
  readonly dailyLimit: number | null;
};

export type QuestDelivery = {
  readonly quest: string;
  readonly quantity: number;
  /** Crystals for the whole quest. */
  readonly pays: number;
  /** Delivering this one item is all the quest asks. */
  readonly alone: boolean;
};

export type ItemSources = {
  readonly offers: readonly ShopOffer[];
  readonly deliveries: readonly QuestDelivery[];
};

const NOTHING: ItemSources = { offers: [], deliveries: [] };

const sources: ReadonlyMap<string, ItemSources> = new Map(
  Object.entries(content.items),
);

/** An item by its Minecraft id without the namespace. */
export function itemSources(id: string): ItemSources {
  return sources.get(id) ?? NOTHING;
}
