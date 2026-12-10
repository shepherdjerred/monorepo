package com.shepherdjerred.thestorm.seasonal.domain;

import java.util.List;

/** Rewards for reaching {@code finds} collectibles in one hunt. */
public record HuntTier(int finds, List<Reward> rewards) {
  public HuntTier {
    rewards = List.copyOf(rewards);
    if (rewards.isEmpty()) {
      throw new IllegalArgumentException("a hunt tier needs rewards");
    }
  }
}
