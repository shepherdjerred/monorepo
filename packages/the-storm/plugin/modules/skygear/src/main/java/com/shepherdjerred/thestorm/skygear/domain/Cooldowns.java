package com.shepherdjerred.thestorm.skygear.domain;

import java.time.Duration;
import java.time.Instant;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/** When each player's item is ready again. Outlives a relog, unlike the client's own display. */
public final class Cooldowns {

  private final Map<UUID, Instant> readyAt = new HashMap<>();

  /** How long {@code player} must still wait; zero when ready. */
  public Duration left(UUID player, Instant now) {
    var ready = readyAt.get(player);
    if (ready == null || !now.isBefore(ready)) {
      readyAt.remove(player);
      return Duration.ZERO;
    }
    return Duration.between(now, ready);
  }

  public void start(UUID player, Instant ready) {
    readyAt.put(player, ready);
  }

  public void clear(UUID player) {
    readyAt.remove(player);
  }
}
