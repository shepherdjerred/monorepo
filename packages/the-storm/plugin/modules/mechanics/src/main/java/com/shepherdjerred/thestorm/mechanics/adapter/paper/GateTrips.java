package com.shepherdjerred.thestorm.mechanics.adapter.paper;

import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import java.util.List;
import org.bukkit.World;

/**
 * Counts Stargate arrivals. A pair of gates is declared when it is first travelled, so only pairs
 * that can reach each other, including newly built ones, take a place under the counter's limit.
 */
final class GateTrips {

  private final GameCounters counters;

  GateTrips(GameCounters counters) {
    this.counters = counters;
    counters.declare(GameCounter.STARGATE_TRIPS, List.of());
  }

  /** One player arrived in {@code world}; {@code trip} is a {@code StargateCounterKeys} pair. */
  void arrived(String trip, World world) {
    counters.declare(GameCounter.STARGATE_TRIPS, List.of(trip));
    counters.add(GameCounter.STARGATE_TRIPS, trip, world);
  }
}
