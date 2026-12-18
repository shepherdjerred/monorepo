package com.shepherdjerred.thestorm.stats.domain;

import java.time.Duration;
import java.time.Instant;

/**
 * One player's token bucket of forgiven floating kicks. The bucket holds at most {@code capacity}
 * tokens, the player's hourly rate, and refills continuously at that rate. {@code asOf} is when
 * {@code tokens} was last true; a bucket emptied by a movement finding has {@code asOf} at the end
 * of the cooldown, so it stays empty until then.
 *
 * @param tokens whole and partial tokens available at {@code asOf}
 * @param capacity the hourly rate the bucket was last refilled at
 * @param asOf the instant {@code tokens} describes
 */
public record FloatingAllowance(double tokens, int capacity, Instant asOf) {

  private static final double MILLIS_PER_HOUR = Duration.ofHours(1).toMillis();

  public FloatingAllowance {
    if (capacity < 0) {
      throw new IllegalArgumentException("capacity must not be negative");
    }
    if (tokens < 0.0 || tokens > capacity) {
      throw new IllegalArgumentException("tokens must be 0.." + capacity + ", got " + tokens);
    }
  }

  /** A full bucket for a player first seen at {@code now}. */
  public static FloatingAllowance full(int perHour, Instant now) {
    return new FloatingAllowance(perHour, perHour, now);
  }

  /** An empty bucket that starts refilling only at {@code until}. */
  public FloatingAllowance emptyUntil(Instant until) {
    return new FloatingAllowance(0.0, capacity, until);
  }

  /** The bucket at {@code now} for a player whose tier now allows {@code perHour}. */
  public FloatingAllowance at(int perHour, Instant now) {
    if (!now.isAfter(asOf)) {
      return new FloatingAllowance(Math.min(tokens, perHour), perHour, asOf);
    }
    var hours = Duration.between(asOf, now).toMillis() / MILLIS_PER_HOUR;
    return new FloatingAllowance(Math.min(perHour, tokens + hours * perHour), perHour, now);
  }

  /** Whether a whole token is available. */
  public boolean canSpend() {
    return tokens >= 1.0;
  }

  /** The bucket after spending one whole token. */
  public FloatingAllowance spend() {
    if (!canSpend()) {
      throw new IllegalStateException("no token to spend");
    }
    return new FloatingAllowance(tokens - 1.0, capacity, asOf);
  }

  /**
   * Whether the bucket has refilled to its capacity by {@code now}, so forgetting it loses nothing.
   */
  public boolean isFullAt(Instant now) {
    return !now.isBefore(asOf) && at(capacity, now).tokens() >= capacity;
  }
}
