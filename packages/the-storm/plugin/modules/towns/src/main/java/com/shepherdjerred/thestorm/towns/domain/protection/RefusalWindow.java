package com.shepherdjerred.thestorm.towns.domain.protection;

import java.util.HashMap;
import java.util.Map;

/**
 * Lets a refusal the server repeats every tick count once per window: a player standing on a kept
 * item, or a hopper stuck against a lock, is one refusal per {@code windowMillis} for each distinct
 * {@code spot}, not twenty a second. A different spot counts at once. Main thread only.
 */
public final class RefusalWindow {

  /** Past this many remembered spots, expired ones are dropped before another is added. */
  private static final int PRUNE_AT = 4096;

  private final long windowMillis;
  private final Map<Object, Long> counted = new HashMap<>();

  public RefusalWindow(long windowMillis) {
    if (windowMillis < 0) {
      throw new IllegalArgumentException("windowMillis must not be negative: " + windowMillis);
    }
    this.windowMillis = windowMillis;
  }

  /**
   * True when the refusal at {@code spot} should count now: the first time, or once {@code
   * windowMillis} has passed since it last counted. {@code spot} needs value equality.
   */
  public boolean counts(Object spot, long nowMillis) {
    var previous = counted.get(spot);
    if (previous != null && nowMillis - previous < windowMillis) {
      return false;
    }
    if (counted.size() >= PRUNE_AT) {
      counted.values().removeIf(at -> nowMillis - at >= windowMillis);
      if (counted.size() >= PRUNE_AT) {
        // Thousands of live spots at once: start over rather than grow without bound.
        counted.clear();
      }
    }
    counted.put(spot, nowMillis);
    return true;
  }
}
