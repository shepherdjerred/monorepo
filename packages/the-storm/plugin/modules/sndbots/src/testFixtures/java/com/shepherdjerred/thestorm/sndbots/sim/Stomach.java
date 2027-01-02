package com.shepherdjerred.thestorm.sndbots.sim;

/** A body's food, as vanilla spends it: a full stomach heals fast, a fed one slowly. */
final class Stomach {

  static final double SPRINTING = 0.1;
  static final double ATTACKING = 0.1;
  static final double BEING_HURT = 0.1;

  private static final double EXHAUSTION_STEP = 4;
  private static final int FULL = 20;
  private static final int FED = 18;
  private static final int FAST_TICKS = 10;
  private static final int SLOW_TICKS = 80;
  private static final double HEAL_COST = 6;

  private int food = FULL;
  private double saturation = 5;
  private double exhaustion;
  private int timer;

  void tire(double amount) {
    exhaustion += amount;
  }

  /** One tick; returns how much a hurt body heals. */
  double tick(boolean hurt) {
    if (exhaustion > EXHAUSTION_STEP) {
      exhaustion -= EXHAUSTION_STEP;
      if (saturation > 0) saturation = Math.max(0, saturation - 1);
      else food = Math.max(0, food - 1);
    }
    if (!hurt || food < FED) {
      timer = 0;
      return 0;
    }
    timer++;
    var fast = saturation > 0 && food >= FULL;
    if (timer < (fast ? FAST_TICKS : SLOW_TICKS)) return 0;
    timer = 0;
    var spent = fast ? Math.min(saturation, HEAL_COST) : HEAL_COST;
    exhaustion += spent;
    return spent / HEAL_COST;
  }
}
