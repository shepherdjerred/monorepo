package com.shepherdjerred.thestorm.skills.domain;

/** The capped, monotonic 1–1000 experience curve. Level zero means untrained. */
public final class Experience {

  public static final int MAX_LEVEL = 1000;

  private Experience() {}

  /** Total experience required to attain {@code level}. */
  public static long required(int level) {
    if (level < 0 || level > MAX_LEVEL) {
      throw new IllegalArgumentException("level must be between 0 and 1000");
    }
    long n = level;
    return 15L * n + n * (n - 1) / 5 + 9L * n * n * n / 5000;
  }

  /** Finds the attained level without per-award iteration. */
  public static int level(long experience) {
    if (experience < 0) {
      throw new IllegalArgumentException("experience must be nonnegative");
    }
    int low = 0;
    int high = MAX_LEVEL;
    while (low < high) {
      int middle = (low + high + 1) / 2;
      if (required(middle) <= experience) {
        low = middle;
      } else {
        high = middle - 1;
      }
    }
    return low;
  }

  /** Adds a positive award and stops at the maximum level. */
  public static long award(long current, long amount) {
    if (current < 0 || amount <= 0) {
      throw new IllegalArgumentException("experience and award must be valid");
    }
    return Math.min(required(MAX_LEVEL), Math.addExact(current, amount));
  }

  /** Experience earned past the current level's threshold, or zero if at {@link #MAX_LEVEL}. */
  public static long xpIntoLevel(long experience) {
    int currentLevel = level(experience);
    if (currentLevel == MAX_LEVEL) {
      return 0L;
    }
    return experience - required(currentLevel);
  }

  /**
   * Total experience span required to advance from the current level to the next, or zero if at
   * {@link #MAX_LEVEL}.
   */
  public static long xpForNextLevel(long experience) {
    int currentLevel = level(experience);
    if (currentLevel == MAX_LEVEL) {
      return 0L;
    }
    return required(currentLevel + 1) - required(currentLevel);
  }

  /** Progress within the current level in {@code [0.0, 1.0]}, or {@code 1.0} if at max level. */
  public static double progressFraction(long experience) {
    int currentLevel = level(experience);
    if (currentLevel == MAX_LEVEL) {
      return 1.0;
    }
    long span = required(currentLevel + 1) - required(currentLevel);
    return (double) (experience - required(currentLevel)) / (double) span;
  }
}
