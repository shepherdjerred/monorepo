package com.shepherdjerred.thestorm.mobs.domain.level;

import java.time.Duration;

/**
 * How a player's active playtime unlocks wilderness difficulty. Progress is {@code (t / T)^k}: zero
 * for a new player, one at {@code fullDifficultyAfter}, and slow at first when {@code easeExponent}
 * is above one, so the early hours stay close to vanilla Normal. The same progress raises the spawn
 * level ceiling from 1 to the cap and the damage hostile mobs deal to the player from Normal to
 * {@code playerDamageAtFull}.
 *
 * @param fullDifficultyAfter active playtime at which progress reaches one
 * @param easeExponent {@code k}; 1 is linear, 2 reaches a quarter of the way at half the time
 * @param playerDamageAtFull the multiplier on mob damage to a fully progressed player; 1.5 matches
 *     vanilla Hard on a Normal server
 */
public record Progression(
    Duration fullDifficultyAfter, double easeExponent, double playerDamageAtFull) {

  /** Beyond this, a single hit would dwarf even vanilla Hard's spread over Easy. */
  private static final double MAX_PLAYER_DAMAGE = 3;

  public Progression {
    if (fullDifficultyAfter.toMillis() < 1) {
      throw new IllegalArgumentException("fullDifficultyAfter must be positive");
    }
    if (!Double.isFinite(easeExponent) || easeExponent < 1) {
      throw new IllegalArgumentException(
          "easeExponent must be at least 1 (an ease-in curve): " + easeExponent);
    }
    if (!Double.isFinite(playerDamageAtFull)
        || playerDamageAtFull < 1
        || playerDamageAtFull > MAX_PLAYER_DAMAGE) {
      throw new IllegalArgumentException(
          "playerDamageAtFull must be from 1 to " + MAX_PLAYER_DAMAGE + ": " + playerDamageAtFull);
    }
  }

  /** Progress from 0 (no active playtime) to 1 (at or past {@code fullDifficultyAfter}). */
  public double progress(long activeMillis) {
    if (activeMillis < 0) throw new IllegalArgumentException("activeMillis must be non-negative");
    var t = Math.min(activeMillis / (double) fullDifficultyAfter.toMillis(), 1.0);
    return Math.pow(t, easeExponent);
  }

  /** The highest level that may spawn for this much active playtime, from 1 up to {@code cap}. */
  public int levelCeiling(long activeMillis, int cap) {
    if (cap < 1) throw new IllegalArgumentException("cap must be positive: " + cap);
    return 1 + (int) Math.floor(progress(activeMillis) * (cap - 1));
  }

  /** The multiplier on damage hostile mobs deal to a player with this much active playtime. */
  public double playerDamageFactor(long activeMillis) {
    return 1 + (playerDamageAtFull - 1) * progress(activeMillis);
  }
}
