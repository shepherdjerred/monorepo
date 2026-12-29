package com.shepherdjerred.thestorm.towns.domain.claiming;

import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** Exact scope and price shown to the player, compared again on confirmation. */
public record ClaimPlan(
    Selection selection, List<Claim> additions, Limits limits, Optional<Slot> outpost) {
  public record Selection(UUID player, UUID town, ChunkPos center, int radius) {}

  public record Limits(int owned, int allowance, Optional<Neighbor> nearest) {}

  public UUID player() {
    return selection.player();
  }

  public UUID town() {
    return selection.town();
  }

  public ChunkPos center() {
    return selection.center();
  }

  public int radius() {
    return selection.radius();
  }

  public int owned() {
    return limits.owned();
  }

  public int allowance() {
    return limits.allowance();
  }

  public Optional<Neighbor> nearest() {
    return limits.nearest();
  }

  public ClaimPlan {
    additions = List.copyOf(additions);
    if (additions.isEmpty()) throw new IllegalArgumentException("empty claim selection");
  }

  /** Nearest relevant neighbor, using Chebyshev distance in the selection's world. */
  public record Neighbor(UUID town, int distance, int minimum) {
    public boolean blocked() {
      return distance < minimum;
    }
  }

  /** Reusing an already paid slot costs zero. */
  public record Slot(int number, int price) {}
}
