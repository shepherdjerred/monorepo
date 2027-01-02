package com.shepherdjerred.thestorm.war.domain;

import java.util.stream.DoubleStream;

/**
 * Whom a blast would catch. Blasts hurt both sides, so an automaton looks before it sets one off.
 *
 * @param friends how many of its own side, turrets included
 * @param foes how many of the other
 */
public record Toll(int friends, int foes) {

  /** How far off a blast of {@code power} hurts fighters, in blocks. */
  public static double reach(double power) {
    return 2 * power;
  }

  /**
   * The toll of a blast that reaches {@code reach} blocks, among friends and foes that far away.
   */
  public static Toll of(double reach, DoubleStream friends, DoubleStream foes) {
    return new Toll(within(reach, friends), within(reach, foes));
  }

  private static int within(double reach, DoubleStream distances) {
    return (int) distances.filter(distance -> distance <= reach).count();
  }

  /** Whether an automaton would set it off: not with more friends than enemies in reach. */
  public boolean worthIt() {
    return friends <= foes;
  }
}
