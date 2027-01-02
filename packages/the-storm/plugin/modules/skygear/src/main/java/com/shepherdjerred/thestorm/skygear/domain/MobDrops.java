package com.shepherdjerred.thestorm.skygear.domain;

/**
 * The chance a hostile Skylands mob drops one Skyglass.
 *
 * @param base the chance at level 0
 * @param perLevel how much each level adds
 * @param most the highest chance
 */
public record MobDrops(double base, double perLevel, double most) {

  public MobDrops {
    if (base < 0 || perLevel < 0 || most < base || most > 1) {
      throw new IllegalArgumentException("mob drop chances must run from 0 to 1");
    }
  }

  public double chance(int level) {
    return Math.min(most, base + perLevel * level);
  }
}
