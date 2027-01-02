package com.shepherdjerred.thestorm.war.domain;

import java.util.Collection;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Predicate;
import java.util.stream.Stream;

/**
 * The war as it stands when one side is told what to do.
 *
 * @param war the ground and both armies
 * @param standing how many of each side stand in each chunk
 * @param bots where the side's living automatons stand, always in the same order
 * @param players where each of its players stands
 */
public record Scene(
    War war, Map<Tile, Headcount> standing, Map<UUID, Tile> bots, Map<UUID, Tile> players) {

  Conquest conquest() {
    return war.conquest();
  }

  /** How many of {@code side} stand in {@code tile}. */
  int in(Tile tile, Side side) {
    return standing.getOrDefault(tile, Headcount.NOBODY).of(side);
  }

  /** How many of {@code side} stand in {@code tile} or beside it. */
  int near(Tile tile, Side side) {
    return Stream.concat(Stream.of(tile), tile.neighbours().stream())
        .mapToInt(next -> in(next, side))
        .sum();
  }

  /** The chunk most of {@code some} are in, of those that are {@code ground}, if any are. */
  Optional<Tile> most(Collection<UUID> some, Predicate<Tile> ground) {
    var counts = new LinkedHashMap<Tile, Integer>();
    for (var bot : some) {
      var at = bots.get(bot);
      if (at != null && ground.test(at)) counts.merge(at, 1, Integer::sum);
    }
    return counts.entrySet().stream().max(Map.Entry.comparingByValue()).map(Map.Entry::getKey);
  }

  /** Whether {@code side} has, or will have, anybody in the field. */
  boolean fielded(Side side) {
    return war.army(side).left() > 0
        || standing.values().stream().anyMatch(count -> count.of(side) > 0);
  }
}
