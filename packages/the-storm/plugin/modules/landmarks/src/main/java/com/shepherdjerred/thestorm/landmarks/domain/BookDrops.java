package com.shepherdjerred.thestorm.landmarks.domain;

import java.util.List;
import java.util.OptionalInt;
import java.util.random.RandomGenerator;

/**
 * Spell books from ordinary Skylands monsters.
 *
 * @param base the chance at level 0
 * @param perLevel how much each level adds
 * @param most the highest chance
 * @param tiers which tier of book each level gives, from the lowest level up
 */
public record BookDrops(double base, double perLevel, double most, List<Tier> tiers) {

  /**
   * The books of a range of mob levels.
   *
   * @param from the lowest mob level this is for
   * @param best the highest tier of book such a mob may drop; lower ones are more likely
   */
  public record Tier(int from, int best) {
    public Tier {
      Checks.that(from >= 0 && best >= 1 && best <= 5, "book tiers run from 1 to 5");
    }
  }

  public BookDrops {
    tiers = List.copyOf(tiers);
    Checks.share("base", base);
    Checks.share("most", most);
    Checks.that(perLevel >= 0 && most >= base, "book drop chances must not fall with the level");
    Checks.that(!tiers.isEmpty() && tiers.getFirst().from() == 0, "book tiers start at level 0");
    for (var k = 1; k < tiers.size(); k++) {
      Checks.that(tiers.get(k).from() > tiers.get(k - 1).from(), "book tiers must be in order");
    }
  }

  public double chance(int level) {
    return Math.min(most, base + perLevel * level);
  }

  /** The tier of the book a mob drops, or empty when it drops none. */
  public OptionalInt roll(int level, RandomGenerator random) {
    if (random.nextDouble() >= chance(level)) return OptionalInt.empty();
    var best = 1;
    for (var tier : tiers) if (level >= tier.from()) best = tier.best();
    // Each tier is half as likely as the one below it.
    var tier = 1;
    while (tier < best && random.nextInt(3) == 0) tier++;
    return OptionalInt.of(tier);
  }
}
