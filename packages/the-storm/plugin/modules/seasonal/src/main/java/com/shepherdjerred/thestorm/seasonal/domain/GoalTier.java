package com.shepherdjerred.thestorm.seasonal.domain;

import java.util.List;

/** Rewards every eligible contributor earns once the server total reaches {@code at}. */
public record GoalTier(long at, List<Reward> rewards) {
  public GoalTier {
    rewards = List.copyOf(rewards);
    if (rewards.isEmpty()) {
      throw new IllegalArgumentException("a goal tier needs rewards");
    }
  }
}
