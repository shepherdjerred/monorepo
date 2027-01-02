package com.shepherdjerred.thestorm.landmarks.domain;

/**
 * How much harder an event gets for each player after the first, up to four.
 *
 * @param health more health for each mob, as a share of its own
 * @param count more mobs, as a share of their number
 * @param boss more health for a boss
 */
public record Crowd(double health, double count, double boss) {
  /** More players than this change nothing. */
  public static final int MOST = 4;

  /** Four players never face more than this many times what one does. */
  private static final double LIMIT = 4;

  public Crowd {
    Checks.that(health >= 0 && count >= 0 && boss >= 0, "a crowd never makes an event easier");
    Checks.that(
        factor(health, MOST) * factor(count, MOST) <= LIMIT + 1e-9,
        "four players must not face more than " + LIMIT + " times the mobs' health");
    Checks.that(factor(boss, MOST) <= LIMIT + 1e-9, "a boss may have at most 4 times its health");
  }

  private static double factor(double each, int players) {
    return 1 + each * (Math.clamp(players, 1, MOST) - 1);
  }

  /** How many times its own health a mob has. */
  public double health(int players) {
    return factor(health, players);
  }

  /** How many times its own health a boss has. */
  public double boss(int players) {
    return factor(boss, players);
  }

  /** How many mobs come instead of {@code alone}. Rounds down, so the limit holds. */
  public int count(int alone, int players) {
    return (int) Math.floor(alone * factor(count, players) + 1e-9);
  }
}
