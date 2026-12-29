package com.shepherdjerred.thestorm.towns.domain.claiming;

import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import com.shepherdjerred.thestorm.towns.domain.land.Claim;
import java.util.Comparator;
import java.util.List;
import java.util.Optional;
import java.util.UUID;

/** Visit the expanded bounding box only once, regardless of how many chunks the square adds. */
public final class ClaimSpacing {
  private ClaimSpacing() {}

  private static final Comparator<ClaimPlan.Neighbor> PRIORITY =
      Comparator.comparing(ClaimPlan.Neighbor::blocked)
          .reversed()
          .thenComparingInt(ClaimPlan.Neighbor::distance)
          .thenComparing(ClaimPlan.Neighbor::town)
          .thenComparing(Comparator.comparingInt(ClaimPlan.Neighbor::minimum).reversed());

  public record Area(ChunkPos center, int radius, List<ChunkPos> added) {
    public Area(ChunkPos center) {
      this(center, 0, List.of(center));
    }

    public Area {
      added = List.copyOf(added);
    }
  }

  public static Optional<ClaimPlan.Neighbor> nearest(
      ClaimPolicy policy, ClaimMap map, UUID town, Area area) {
    int warning = policy.expansion().warningDistance();
    return area.center().square(warning + area.radius()).stream()
        .flatMap(chunk -> map.claimAt(chunk).stream())
        .filter(other -> !other.townId().equals(town))
        .map(other ->
            new ClaimPlan.Neighbor(
                other.townId(), distance(other.chunk(), area.added()), minimum(policy, map, other)))
        .filter(neighbor -> neighbor.distance() <= warning)
        .min(PRIORITY);
  }

  private static int minimum(ClaimPolicy policy, ClaimMap map, Claim other) {
    if (map.camp(other.townId())) return policy.buffer() + 1;
    return map.core(other.townId()).filter(other.chunk()::equals).isPresent()
        ? policy.expansion().coreDistance()
        : policy.expansion().townDistance();
  }

  private static int distance(ChunkPos other, List<ChunkPos> added) {
    int shortest = Integer.MAX_VALUE;
    for (var chunk : added) {
      int distance = Math.max(Math.abs(other.x() - chunk.x()), Math.abs(other.z() - chunk.z()));
      shortest = Math.min(shortest, distance);
    }
    return shortest;
  }
}
