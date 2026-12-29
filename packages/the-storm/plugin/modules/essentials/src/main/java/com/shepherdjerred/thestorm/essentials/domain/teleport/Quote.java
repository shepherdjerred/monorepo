package com.shepherdjerred.thestorm.essentials.domain.teleport;

import java.time.Duration;

/**
 * What a teleport costs right now. Nothing is recorded until the player arrives.
 *
 * @param kind the teleport kind
 * @param cost crystals to charge; zero means free
 * @param cooldown time before this kind can be used again, starting on arrival
 * @param dailyFreeSpawn whether this quote spends the player's daily free {@code /spawn} allowance
 */
public record Quote(TeleportKind kind, long cost, Duration cooldown, boolean dailyFreeSpawn) {

  public Quote(TeleportKind kind, long cost, Duration cooldown) {
    this(kind, cost, cooldown, false);
  }

  public Quote {
    if (cost < 0) {
      throw new IllegalArgumentException("cost must not be negative: " + cost);
    }
    if (cooldown.isNegative()) {
      throw new IllegalArgumentException("cooldown must not be negative: " + cooldown);
    }
    if (dailyFreeSpawn && (kind != TeleportKind.SPAWN || cost != 0)) {
      throw new IllegalArgumentException("dailyFreeSpawn requires a free SPAWN quote");
    }
  }
}
