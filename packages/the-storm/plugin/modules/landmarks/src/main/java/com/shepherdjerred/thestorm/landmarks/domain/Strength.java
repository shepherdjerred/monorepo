package com.shepherdjerred.thestorm.landmarks.domain;

/**
 * How much stronger bosses and hazards are at the highest mob level. Ordinary mobs of an event take
 * their level from the mobs module instead.
 *
 * @param cap the highest level
 * @param health more health at the highest level, as a share
 * @param damage more damage at the highest level, as a share
 */
public record Strength(int cap, double health, double damage) {

  public Strength {
    Checks.that(cap >= 1, "the level cap must be at least 1: " + cap);
    Checks.that(health >= 0 && damage >= 0, "levels never make anything weaker");
  }

  public double health(int level) {
    return 1 + health * share(level);
  }

  public double damage(int level) {
    return 1 + damage * share(level);
  }

  private double share(int level) {
    return Math.clamp((double) level / cap, 0, 1);
  }
}
