package com.shepherdjerred.thestorm.stats.domain;

import java.time.Duration;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.function.BooleanSupplier;

/** One early movement recovery per connection, shared by the server and packet threads. */
public final class JoinMovementGrace {
  private static final Duration WINDOW = Duration.ofSeconds(5);

  // Each join has its own identity, including a reconnect at the same clock instant.
  private static final class Join {
    private final Instant at;

    private Join(Instant at) {
      this.at = at;
    }
  }

  private final BooleanSupplier enabled;
  private final Map<UUID, Join> joins = new ConcurrentHashMap<>();

  public JoinMovementGrace(BooleanSupplier enabled) {
    this.enabled = enabled;
  }

  public void begin(UUID player, Instant now) {
    joins.put(player, new Join(now));
  }

  public void forget(UUID player) {
    joins.remove(player);
  }

  /** Spends the current join's recovery and returns the elapsed time for its audit record. */
  public Optional<Duration> tryRecover(UUID player, Instant now) {
    if (!enabled.getAsBoolean()) {
      return Optional.empty();
    }
    var join = joins.get(player);
    if (join == null) {
      return Optional.empty();
    }
    var elapsed = Duration.between(join.at, now);
    if (elapsed.isNegative() || elapsed.compareTo(WINDOW) >= 0) {
      return Optional.empty();
    }
    return joins.remove(player, join) ? Optional.of(elapsed) : Optional.empty();
  }
}
