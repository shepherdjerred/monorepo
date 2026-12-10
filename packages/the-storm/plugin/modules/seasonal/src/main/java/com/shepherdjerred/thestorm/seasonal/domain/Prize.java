package com.shepherdjerred.thestorm.seasonal.domain;

import java.util.List;

/** Rewards for every contest standing from {@code fromRank} to {@code toRank} inclusive. */
public record Prize(int fromRank, int toRank, List<Reward> rewards) {
  public Prize {
    if (fromRank < 1 || toRank < fromRank) {
      throw new IllegalArgumentException("prize ranks must be 1 or more and in order");
    }
    rewards = List.copyOf(rewards);
    if (rewards.isEmpty()) {
      throw new IllegalArgumentException("a prize needs rewards");
    }
  }

  public boolean covers(int rank) {
    return rank >= fromRank && rank <= toRank;
  }
}
