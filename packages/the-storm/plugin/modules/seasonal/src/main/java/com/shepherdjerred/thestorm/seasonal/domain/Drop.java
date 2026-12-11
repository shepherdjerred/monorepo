package com.shepherdjerred.thestorm.seasonal.domain;

import java.util.List;
import java.util.random.RandomGenerator;

/**
 * A themed item an ordinary mob may drop. The chance rises by {@code perLevel} for each level of a
 * levelled mob, capped at {@code maxChance}.
 */
public record Drop(
    List<String> mobs,
    double chance,
    double perLevel,
    double maxChance,
    String material,
    int amount) {

  public Drop {
    mobs = List.copyOf(mobs);
    if (mobs.isEmpty()) {
      throw new IllegalArgumentException("a drop must name at least one mob");
    }
    mobs.forEach(Reward::requireMaterial);
    if (!(chance > 0 && chance <= maxChance && maxChance <= 1 && perLevel >= 0)) {
      throw new IllegalArgumentException(
          "drop chances need 0 < chance <= maxChance <= 1, perLevel >= 0");
    }
    Reward.requireMaterial(material);
    if (amount < 1 || amount > 64) {
      throw new IllegalArgumentException("drop amount must be 1..64");
    }
  }

  public boolean appliesTo(String entityType) {
    return mobs.contains(entityType);
  }

  /** The chance for a mob of {@code level} (0 for an unlevelled mob). */
  public double chanceAt(int level) {
    return Math.min(maxChance, chance + perLevel * Math.max(0, level));
  }

  /** Whether this kill drops the item. */
  public boolean roll(int level, RandomGenerator random) {
    return random.nextDouble() < chanceAt(level);
  }
}
