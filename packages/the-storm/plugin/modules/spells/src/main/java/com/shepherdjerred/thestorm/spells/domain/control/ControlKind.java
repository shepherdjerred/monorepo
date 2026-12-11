package com.shepherdjerred.thestorm.spells.domain.control;

/**
 * How a spell controls a mob for a while. Each kind says what the mob may still do; the adapter
 * applies it and always restores the mob when the control ends.
 */
public enum ControlKind {
  /** Lullaby: the mob forgets its target and stands still until the timer ends or it is hit. */
  CALM,
  /** Fear: the mob runs away from the caster and may not pick a target. */
  FLEE,
  /** Charm: the mob attacks other hostile mobs and never targets its caster. */
  CHARM,
  // Spells batch 5
  /**
   * Stasis and Time Stop: the mob is held in place with its AI and gravity off; it may not target,
   * attack or be hurt until the timer ends.
   */
  FROZEN;

  /**
   * True when a controlled mob may not take {@code isCaster ? its caster : another creature} as its
   * target.
   */
  public boolean refusesTarget(boolean isCaster) {
    return switch (this) {
      case CALM, FLEE, FROZEN -> true;
      case CHARM -> isCaster;
    };
  }

  /** True when being hurt ends the control (a calmed mob wakes up). */
  public boolean endsWhenHurt() {
    return this == CALM;
  }

  /** True when a controlled creeper may not ignite. */
  public boolean stopsFuse() {
    return this == CALM || this == FLEE || this == FROZEN;
  }

  /** True when the control turns the mob's AI off, which a crash could leave persisted. */
  public boolean pausesAi() {
    return this == CALM || this == FROZEN;
  }

  // Spells batch 5

  /**
   * True when the control also turns the mob's gravity off, holds it still and makes it immune to
   * damage and harmless; the server saves the gravity change too, so it carries its own marker.
   */
  public boolean holdsStill() {
    return this == FROZEN;
  }
}
