package com.shepherdjerred.thestorm.skills.app;

import java.util.UUID;
import java.util.function.Predicate;

/**
 * Extra skill XP multipliers other modules contribute, such as a seasonal event's XP weekend. Each
 * boost has a name (shown in the {@code /skills} XP breakdown), a factor that multiplies the award
 * after every built-in bonus, and a predicate saying which awards it applies to right now. Boosts
 * stack by multiplying. Provided by the skills module; a module enabled later requires it and
 * registers while it enables. Thread-safe.
 */
public interface XpBoosts {

  /** The most one boost may multiply an award by. */
  double MAX_FACTOR = 10.0;

  /**
   * One XP award a boost is asked about.
   *
   * @param player who earns it
   * @param skillId the skill's lowercase id, such as {@code mining}
   */
  record Award(UUID player, String skillId) {}

  /**
   * Adds the boost {@code name}: every award {@code applies} accepts is multiplied by {@code
   * factor}. {@code applies} is asked on the main thread for each award, so it must be cheap.
   *
   * @param name a lowercase id such as {@code winter-vigil}, unique among boosts
   * @throws IllegalArgumentException if {@code name} is malformed or already registered, or {@code
   *     factor} is not above 0 and at most {@link #MAX_FACTOR}
   */
  void register(String name, double factor, Predicate<Award> applies);

  /** Removes the boost {@code name}, when its module disables. Unknown names change nothing. */
  void unregister(String name);
}
