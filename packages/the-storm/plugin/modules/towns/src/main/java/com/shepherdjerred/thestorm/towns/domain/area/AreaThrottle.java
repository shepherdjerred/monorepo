package com.shepherdjerred.thestorm.towns.domain.area;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/**
 * Keeps a player pacing along a border from being told the same crossing over and over. Each
 * crossing, from one area key to another, is told at most once per {@code cooldownMillis}; a
 * different crossing is told at once. Main thread only.
 */
public final class AreaThrottle {

  /** How often the same crossing is repeated to one player. */
  public static final long COOLDOWN_MILLIS = 5_000;

  private final long cooldownMillis;
  private final Map<UUID, Map<Crossing, Long>> told = new HashMap<>();

  public AreaThrottle(long cooldownMillis) {
    if (cooldownMillis < 0) {
      throw new IllegalArgumentException("cooldownMillis must not be negative: " + cooldownMillis);
    }
    this.cooldownMillis = cooldownMillis;
  }

  /** True when {@code player} should be told about crossing {@code from} → {@code to} now. */
  public boolean shouldTell(UUID player, Area from, Area to, long nowMillis) {
    var crossings = told.computeIfAbsent(player, _ -> new HashMap<>());
    crossings.values().removeIf(at -> nowMillis - at >= cooldownMillis);
    return crossings.putIfAbsent(new Crossing(from.key(), to.key()), nowMillis) == null;
  }

  /** Forgets {@code player}, for example when they leave. */
  public void forget(UUID player) {
    told.remove(player);
  }

  private record Crossing(String from, String to) {}
}
