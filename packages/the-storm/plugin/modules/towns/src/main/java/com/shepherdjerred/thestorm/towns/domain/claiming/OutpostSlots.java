package com.shepherdjerred.thestorm.towns.domain.claiming;

import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import java.util.ArrayDeque;
import java.util.Collection;
import java.util.HashSet;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** Licenses are permanent within a world. Joining two bases frees a slot for reuse. */
public final class OutpostSlots {
  private OutpostSlots() {}

  public record Holding(UUID town, String world) {}

  public record Prices(int paid, List<Integer> prices) {
    public Prices {
      prices = List.copyOf(prices);
    }
  }

  public static Optional<ClaimPlan.Slot> next(
      Collection<ChunkPos> held, ChunkPos center, String world, Prices costs) {
    var prices = costs.prices();
    int paid = costs.paid();
    var remaining = new HashSet<ChunkPos>();
    held.stream().filter(chunk -> world.equals(chunk.world())).forEach(remaining::add);
    int occupied = 0;
    while (!remaining.isEmpty()) {
      var queue = new ArrayDeque<ChunkPos>();
      queue.add(remaining.iterator().next());
      boolean founding = false;
      while (!queue.isEmpty()) {
        var current = queue.removeFirst();
        if (!remaining.remove(current)) continue;
        if (current.equals(center)) founding = true;
        queue.addAll(current.edgeNeighbours());
      }
      if (!founding) occupied++;
    }
    if (occupied >= prices.size()) return Optional.empty();
    return Optional.of(
        new ClaimPlan.Slot(occupied + 1, occupied < paid ? 0 : prices.get(occupied)));
  }
}
