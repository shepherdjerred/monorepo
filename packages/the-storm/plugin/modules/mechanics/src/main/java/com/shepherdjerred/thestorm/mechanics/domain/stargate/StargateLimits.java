package com.shepherdjerred.thestorm.mechanics.domain.stargate;

import java.util.List;
import java.util.Optional;

/**
 * How many Stargates a player may own at each Mechanic level.
 *
 * @param byMechanicLevel one entry each for Mechanic I to V, never falling; 0 cannot build
 */
public record StargateLimits(List<Integer> byMechanicLevel) {
  private static final int LEVELS = 5;

  /** The lowest Mechanic level that raises a limit, and the limit it gives. */
  public record Raise(int level, int limit) {}

  public StargateLimits {
    byMechanicLevel = List.copyOf(byMechanicLevel);
    if (byMechanicLevel.size() != LEVELS) {
      throw new IllegalArgumentException("Stargate limits need one entry per Mechanic level");
    }
    var previous = 0;
    for (var limit : byMechanicLevel) {
      if (limit < previous) {
        throw new IllegalArgumentException("Stargate limits must not be negative or fall");
      }
      previous = limit;
    }
    if (previous == 0) {
      throw new IllegalArgumentException("Stargate limits must let some level build");
    }
  }

  /** The most gates a player at {@code level} may own; an untrained player may own none. */
  public int at(int level) {
    return level == 0 ? 0 : byMechanicLevel.get(level - 1);
  }

  /** The lowest level that may build a gate. */
  public int buildLevel() {
    return next(0).orElseThrow().level();
  }

  /** The next level above {@code level} with a higher limit, if any. */
  public Optional<Raise> next(int level) {
    for (var higher = level + 1; higher <= LEVELS; higher++) {
      if (at(higher) > at(level)) return Optional.of(new Raise(higher, at(higher)));
    }
    return Optional.empty();
  }
}
