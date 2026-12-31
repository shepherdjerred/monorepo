package com.shepherdjerred.thestorm.mechanics.adapter.paper;

import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.mechanics.app.StargateCounterKeys;
import java.util.List;
import java.util.UUID;
import org.bukkit.World;
import org.bukkit.entity.Player;

/**
 * Counts Stargate arrivals. A pair of gates is declared when it is first travelled, so only pairs
 * that can reach each other, including newly built ones, take a place under the counter's limit.
 */
final class GateTrips {

  private final GameCounters counters;

  GateTrips(GameCounters counters) {
    this.counters = counters;
    counters.declare(GameCounter.STARGATE_TRIPS, List.of(StargateCounterKeys.PRIVATE));
  }

  /**
   * {@code player} arrived in {@code world}; {@code trip} comes from {@code StargateCounterKeys}.
   */
  void arrived(Player player, String trip, World world) {
    if (!GameCounters.countable(player)) {
      return;
    }
    counters.declare(GameCounter.STARGATE_TRIPS, List.of(trip));
    counters.add(GameCounter.STARGATE_TRIPS, trip, world);
  }

  /** {@code player} left through the World Gate {@code gate} and arrived in {@code world}. */
  void arrivedInWorld(Player player, UUID gate, World world) {
    arrived(player, StargateCounterKeys.worldTrip(gate, world.getName()), world);
  }
}
