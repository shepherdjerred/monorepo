package com.shepherdjerred.thestorm.skills.domain;

import java.util.Map;
import java.util.Optional;
import java.util.TreeMap;
import java.util.random.RandomGenerator;

/**
 * Which spell a treasure scroll teaches. Low-tier spells are common and high-tier spells rare: a
 * tier I spell weighs 5, tier II 4, tier III 3, tier IV 2 and tier V 1.
 */
public final class ScrollDraw {

  /** The highest Spellcaster tier. */
  public static final int MAX_TIER = 5;

  private ScrollDraw() {}

  /**
   * A spell's weight in the draw.
   *
   * @throws IllegalArgumentException for a tier outside 1..5
   */
  public static int weight(int tier) {
    if (tier < 1 || tier > MAX_TIER) {
      throw new IllegalArgumentException("spell tier must be 1.." + MAX_TIER + ": " + tier);
    }
    return MAX_TIER + 1 - tier;
  }

  /**
   * Draws one spell id from {@code tiers} (spell id to tier), weighted by {@link #weight}; empty
   * when there are no spells. Ids are visited in sorted order, so a seeded generator draws the same
   * spell every time.
   */
  public static Optional<String> pick(Map<String, Integer> tiers, RandomGenerator random) {
    var sorted = new TreeMap<>(tiers);
    var total = sorted.values().stream().mapToInt(ScrollDraw::weight).sum();
    if (total == 0) {
      return Optional.empty();
    }
    var roll = random.nextInt(total);
    for (var spell : sorted.entrySet()) {
      roll -= weight(spell.getValue());
      if (roll < 0) {
        return Optional.of(spell.getKey());
      }
    }
    throw new IllegalStateException("the draw passed every spell");
  }
}
