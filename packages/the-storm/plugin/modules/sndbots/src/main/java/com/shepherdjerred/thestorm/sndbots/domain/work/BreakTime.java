package com.shepherdjerred.thestorm.sndbots.domain.work;

import com.shepherdjerred.thestorm.sndbots.domain.live.BlockWork;

/** How long breaking a block takes, by vanilla's rules. */
public final class BreakTime {

  private static final double HARVESTED = 30;
  private static final double WASTED = 100;
  private static final double ROUNDING = 1e-6;

  private BreakTime() {}

  /**
   * The share of a block broken each tick by a body standing on dry ground.
   *
   * @param hardness the block's; negative for one that cannot be broken
   * @param speed how well the tool suits it, 1 for a bare hand
   * @param harvests whether the tool is good enough for the block to be worth anything
   */
  public static double perTick(double hardness, double speed, boolean harvests) {
    if (hardness < 0) return 0;
    return hardness == 0 ? 1 : speed / hardness / (harvests ? HARVESTED : WASTED);
  }

  /** How many ticks that is for a whole block, or {@link BlockWork#UNBREAKABLE}. */
  public static int ticks(double perTick) {
    return perTick <= 0
        ? BlockWork.UNBREAKABLE
        : Math.max(1, (int) Math.ceil(1 / perTick - ROUNDING));
  }

  /** Whether so many ticks' shares add up to a whole block. */
  static boolean whole(double done) {
    return done >= 1 - ROUNDING;
  }
}
