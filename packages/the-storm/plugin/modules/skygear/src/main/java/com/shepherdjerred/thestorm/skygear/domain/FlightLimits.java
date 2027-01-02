package com.shepherdjerred.thestorm.skygear.domain;

import java.time.Duration;

/**
 * How Skylands wears gliders down.
 *
 * @param elytraWear how many times faster elytra wear
 * @param boostShare the part of a firework's boost that is left
 * @param boostRest the wait between two boosts
 */
public record FlightLimits(int elytraWear, double boostShare, Duration boostRest) {

  public FlightLimits {
    if (elytraWear < 1 || boostShare <= 0 || boostShare > 1 || boostRest.isNegative()) {
      throw new IllegalArgumentException("flight limits must slow flight, not help it");
    }
  }

  /**
   * The damage elytra take instead of {@code damage}, which already includes the Unbreaking roll.
   * Vanilla leaves worn-out elytra with one point so they can be repaired; taking more than that
   * would destroy them, so this never does.
   *
   * @param left durability points left before the damage
   */
  public int wear(int damage, int left) {
    if (damage <= 0) {
      return damage;
    }
    return Math.max(damage, Math.min(damage * elytraWear, left - 1));
  }

  /** How many ticks a boost of {@code ticks} lasts; at least one. */
  public int boost(int ticks) {
    return Math.max(1, (int) Math.round(ticks * boostShare));
  }
}
