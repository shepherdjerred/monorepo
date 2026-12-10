package com.shepherdjerred.thestorm.mobs.app;

/**
 * The skill XP bonus a beginner earns at full strength, published by the skills module so {@code
 * /beginnersluck} can show it. The bonus tapers with {@link BeginnerStatus.Status#strength()}.
 *
 * @param full the additive XP multiplier bonus at full strength, such as 0.25 for +25%
 * @param belowLevel skills at or above this level earn no beginner bonus
 */
public record BeginnerXpBonus(double full, int belowLevel) {
  public BeginnerXpBonus {
    if (!Double.isFinite(full) || full < 0) {
      throw new IllegalArgumentException("full must be a non-negative bonus");
    }
    if (belowLevel < 1) throw new IllegalArgumentException("belowLevel must be positive");
  }

  /** The bonus for a skill below {@link #belowLevel()} at this status. */
  public double at(BeginnerStatus.Status status) {
    return full * status.strength();
  }
}
