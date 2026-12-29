package com.shepherdjerred.thestorm.towns.domain.claiming;

import java.util.List;

/** Inclusive minimum distances and the cost of each additional base in a single world. */
public record ExpansionPolicy(
    Distances distances, int maxRadius, NetherRoute route, List<Integer> outpostPrices) {
  public record Distances(int town, int core, int warning) {}

  public record NetherRoute(String world, int corridorWidth) {}

  public int coreDistance() {
    return distances.core();
  }

  public int warningDistance() {
    return distances.warning();
  }

  public int townDistance() {
    return distances.town();
  }

  public String nether() {
    return route.world();
  }

  public int corridorWidth() {
    return route.corridorWidth();
  }

  public ExpansionPolicy {
    outpostPrices = List.copyOf(outpostPrices);
    int townDistance = distances.town();
    int coreDistance = distances.core();
    int warningDistance = distances.warning();
    if (townDistance < 1
        || coreDistance < townDistance
        || warningDistance < coreDistance
        || warningDistance > 32
        || maxRadius < 1
        || maxRadius > 10) {
      throw new IllegalArgumentException("invalid claim distances or radius");
    }
    if (route.world().isBlank() || route.corridorWidth() < 1 || outpostPrices.isEmpty()) {
      throw new IllegalArgumentException("invalid outpost settings");
    }
    int previous = 0;
    for (var price : outpostPrices) {
      if (price <= previous) {
        throw new IllegalArgumentException("outpost prices must rise from a positive amount");
      }
      previous = price;
    }
  }
}
