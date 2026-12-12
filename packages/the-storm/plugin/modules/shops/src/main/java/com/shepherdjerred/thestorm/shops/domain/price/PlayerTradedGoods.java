package com.shepherdjerred.thestorm.shops.domain.price;

import java.util.Set;

/** Diamonds and their direct vanilla sources stay in the player market. */
public final class PlayerTradedGoods {
  private static final Set<String> ITEM_KEYS =
      Set.of("diamond", "diamond_block", "diamond_ore", "deepslate_diamond_ore");

  private PlayerTradedGoods() {}

  public static boolean contains(String itemKey) {
    return ITEM_KEYS.contains(itemKey);
  }
}
