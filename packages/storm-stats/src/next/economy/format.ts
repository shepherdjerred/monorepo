import type { ShopKind } from "@shepherdjerred/storm-stats/shared/next/economy.ts";

export const SHOP_KINDS: Readonly<Record<ShopKind, string>> = {
  catalog: "Server shops",
  admin: "Fixed-price shops",
  chest: "Player chest shops",
};

const PRICE = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

/** Crystals for one item. Some cost a fraction of a crystal. */
export function formatPrice(price: number): string {
  return price < 0.1 ? "under 0.1" : PRICE.format(price);
}
