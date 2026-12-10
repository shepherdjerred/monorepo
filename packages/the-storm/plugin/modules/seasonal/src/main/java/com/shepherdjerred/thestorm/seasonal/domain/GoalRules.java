package com.shepherdjerred.thestorm.seasonal.domain;

import java.util.List;
import java.util.Optional;

/** Community-goal tiers and progress. */
public final class GoalRules {

  private GoalRules() {}

  /** Every tier the total has reached. */
  public static List<GoalTier> reached(List<GoalTier> tiers, long total) {
    return tiers.stream().filter(tier -> tier.at() <= total).toList();
  }

  /** The tiers first reached as the total moved from {@code before} to {@code after}. */
  public static List<GoalTier> crossed(List<GoalTier> tiers, long before, long after) {
    return tiers.stream().filter(tier -> tier.at() > before && tier.at() <= after).toList();
  }

  /** The next tier still ahead of the total. */
  public static Optional<GoalTier> next(List<GoalTier> tiers, long total) {
    return tiers.stream().filter(tier -> tier.at() > total).findFirst();
  }

  /** How full the bar is: the total against the final tier, from 0 to 1. */
  public static float progress(Activity.Goal goal, long total) {
    return (float) Math.clamp((double) total / goal.target(), 0.0, 1.0);
  }

  /** Whether a player's contribution earns the goal's tier rewards. */
  public static boolean eligible(Activity.Goal goal, long contribution) {
    return contribution >= goal.minContribution();
  }
}
