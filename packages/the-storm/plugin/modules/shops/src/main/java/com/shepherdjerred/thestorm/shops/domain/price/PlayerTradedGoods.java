package com.shepherdjerred.thestorm.shops.domain.price;

import java.util.Set;

/**
 * Diamonds and their direct vanilla sources. Player shops set their own prices for them, inside the
 * spread of the one server catalog that buys and sells plain diamonds under a daily limit.
 * Server-owned signs, whose recovered prices predate that spread, may not offer them.
 */
public final class PlayerTradedGoods {
  private static final String DIAMOND = "diamond";
  private static final Set<String> ITEM_KEYS =
      Set.of(DIAMOND, "diamond_block", "diamond_ore", "deepslate_diamond_ore");

  private PlayerTradedGoods() {}

  /** Whether a server-owned sign shop is refused this item. */
  public static boolean contains(String itemKey) {
    return ITEM_KEYS.contains(itemKey);
  }

  /** Whether a catalog is refused this item: blocks and ore would get around the daily limit. */
  public static boolean refusedInCatalogs(String itemKey) {
    return contains(itemKey) && !itemKey.equals(DIAMOND);
  }
}
