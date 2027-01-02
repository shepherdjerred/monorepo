package com.shepherdjerred.thestorm.landmarks.domain.step;

import java.time.Instant;

/** Whether the boss is shielded. An explosion breaks the shield, and it comes back. */
public final class StormShield {
  private final StormBoss.Shield rules;
  private Instant back = Instant.MIN;

  public StormShield(StormBoss.Shield rules) {
    this.rules = rules;
  }

  public boolean up(Instant now) {
    return !now.isBefore(back);
  }

  public void shatter(Instant now) {
    back = now.plus(rules.returns());
  }

  /** What is left of a hit. */
  public double passes(Instant now) {
    return up(now) ? rules.passes() : 1;
  }
}
