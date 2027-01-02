package com.shepherdjerred.thestorm.arena.domain.duel;

import java.util.Map;

/** Portable equipment recipe. Never stores raw item bytes or player-controlled metadata. */
public record DuelItem(
    String material, int amount, String potion, Map<String, Integer> enchantments) {
  public DuelItem {
    enchantments = Map.copyOf(enchantments);
    if (amount < 1
        || amount > 64
        || material.isBlank()
        || potion == null
        || enchantments.values().stream().anyMatch(level -> level <= 0)) {
      throw new IllegalArgumentException("Invalid duel item");
    }
  }
}
