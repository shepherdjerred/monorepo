package com.shepherdjerred.thestorm.mobs.domain.config;

import java.time.Duration;

/** Wilderness difficulty measured in durable active milliseconds since rollout activation. */
public record BeginnerLuck(
    Duration calmFor,
    Duration normalAfter,
    double initialDamageMultiplier,
    int startingLevel,
    double radius,
    int maxAggro,
    int finalMaxAggro) {

  private static final Duration TWO_HOURS_LEFT = Duration.ofHours(2);
  private static final Duration HALF_HOUR_LEFT = Duration.ofMinutes(30);
  private static final int HIGHEST_MOB_CAP = 16;

  /** The announcements a player receives as their allowance runs down, in order. */
  public enum Milestone {
    CALM,
    EASING,
    TWO_HOURS_LEFT,
    HALF_HOUR_LEFT,
    ENDED
  }

  public BeginnerLuck {
    if (startingLevel < 1 || !Double.isFinite(radius) || radius <= 0 || radius > 128) {
      throw new IllegalArgumentException("startingLevel must be positive and radius must be 0-128");
    }
    if (maxAggro < 1 || maxAggro > 8) {
      throw new IllegalArgumentException("maxAggro must be from 1 to 8");
    }
    if (finalMaxAggro < maxAggro || finalMaxAggro > HIGHEST_MOB_CAP) {
      throw new IllegalArgumentException("finalMaxAggro must be from maxAggro to 16");
    }
    if (calmFor.isNegative() || normalAfter.toMillis() <= calmFor.toMillis()) {
      throw new IllegalArgumentException(
          "normalAfter must exceed non-negative calmFor by at least a millisecond");
    }
    if (!Double.isFinite(initialDamageMultiplier)
        || initialDamageMultiplier < 0
        || initialDamageMultiplier > 1) {
      throw new IllegalArgumentException("initialDamageMultiplier must be between 0 and 1");
    }
  }

  /**
   * Zero during the calm period, easing to one at normalAfter along a smoothstep curve, so the ramp
   * starts and finishes with zero slope instead of a kink at either end.
   */
  public double progress(long activeMillis) {
    if (activeMillis < 0) throw new IllegalArgumentException("activeMillis must be non-negative");
    var t =
        Math.clamp(
            (activeMillis - calmFor.toMillis())
                / (double) (normalAfter.toMillis() - calmFor.toMillis()),
            0.0,
            1.0);
    return t * t * (3 - 2 * t);
  }

  public double damageMultiplier(long activeMillis) {
    return initialDamageMultiplier + (1 - initialDamageMultiplier) * progress(activeMillis);
  }

  /** Combat uses level one initially and gradually restores the mob's actual level. */
  public int effectiveLevel(int actualLevel, long activeMillis) {
    if (actualLevel < 1) throw new IllegalArgumentException("actualLevel must be positive");
    var start = Math.min(startingLevel, actualLevel);
    return start + (int) Math.floor((actualLevel - start) * progress(activeMillis));
  }

  /**
   * How many ordinary mobs may gather near or fight this beginner, growing from maxAggro to
   * finalMaxAggro with the ramp. Callers stop applying any cap once normalAfter is reached.
   */
  public int maxAggro(long activeMillis) {
    return (int) Math.round(maxAggro + (finalMaxAggro - maxAggro) * progress(activeMillis));
  }

  /**
   * The latest announcement this much active time has earned. A heads-up whose time falls inside
   * the calm period is skipped, so a short allowance never warns before its ramp has begun.
   */
  public Milestone milestone(long activeMillis) {
    if (activeMillis < 0) throw new IllegalArgumentException("activeMillis must be non-negative");
    if (activeMillis >= normalAfter.toMillis()) return Milestone.ENDED;
    if (headsUp(HALF_HOUR_LEFT, activeMillis)) return Milestone.HALF_HOUR_LEFT;
    if (headsUp(TWO_HOURS_LEFT, activeMillis)) return Milestone.TWO_HOURS_LEFT;
    return activeMillis >= calmFor.toMillis() ? Milestone.EASING : Milestone.CALM;
  }

  private boolean headsUp(Duration left, long activeMillis) {
    var at = normalAfter.minus(left).toMillis();
    return at > calmFor.toMillis() && activeMillis >= at;
  }
}
