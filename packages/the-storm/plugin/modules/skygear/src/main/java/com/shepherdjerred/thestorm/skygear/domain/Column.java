package com.shepherdjerred.thestorm.skygear.domain;

/**
 * A column of rising air.
 *
 * @param base the middle of its foot
 * @param top how far it reaches above its foot, already cut short by any ceiling
 * @param radius how far it reaches sideways
 */
public record Column(Vec base, double top, double radius) {

  /** The band at the top where the air only holds, so a rider floats there and can step off. */
  static final double HOLD = 2;

  /** What the air does to someone. */
  public enum Effect {
    NONE,
    RISE,
    HOLD
  }

  /** What the air does to someone whose feet are at {@code feet}. */
  public Effect on(Vec feet) {
    var up = feet.y() - base.y();
    if (up < -0.5
        || up > top + HOLD
        || Math.hypot(feet.x() - base.x(), feet.z() - base.z()) > radius) {
      return Effect.NONE;
    }
    return up >= top - HOLD ? Effect.HOLD : Effect.RISE;
  }
}
