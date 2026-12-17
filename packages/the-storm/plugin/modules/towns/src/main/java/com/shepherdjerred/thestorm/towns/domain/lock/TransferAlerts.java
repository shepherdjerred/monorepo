package com.shepherdjerred.thestorm.towns.domain.lock;

import java.util.HashMap;
import java.util.Map;
import java.util.UUID;

/**
 * Limits how often a player hears that a lock rule stopped one of their machines: once per site in
 * each cooldown, so a hopper refused every tick sends one line, not twenty a second. A different
 * site is told at once. Main thread only.
 */
public final class TransferAlerts {

  /** How long a player hears nothing more about the same stopped machine. */
  public static final long COOLDOWN_MILLIS = 10 * 60 * 1000L;

  /** Past this many remembered sites, expired ones are dropped before another is added. */
  private static final int PRUNE_AT = 1024;

  private final long cooldownMillis;
  private final Map<Site, Long> told = new HashMap<>();

  public TransferAlerts(long cooldownMillis) {
    if (cooldownMillis < 0) {
      throw new IllegalArgumentException("cooldownMillis must not be negative: " + cooldownMillis);
    }
    this.cooldownMillis = cooldownMillis;
  }

  /** True when {@code player} should be told about the machine at {@code site} now. */
  public boolean shouldTell(UUID player, String site, long nowMillis) {
    var key = new Site(player, site);
    var previous = told.get(key);
    if (previous != null && nowMillis - previous < cooldownMillis) {
      return false;
    }
    if (told.size() >= PRUNE_AT) {
      told.values().removeIf(at -> nowMillis - at >= cooldownMillis);
    }
    told.put(key, nowMillis);
    return true;
  }

  /** Forgets {@code player}, for example when they leave. */
  public void forget(UUID player) {
    told.keySet().removeIf(key -> key.player().equals(player));
  }

  private record Site(UUID player, String site) {}
}
