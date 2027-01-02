package com.shepherdjerred.thestorm.war.domain;

import java.util.ArrayDeque;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.stream.Stream;

/**
 * Where reinforcements join: behind their own side's front, so nobody spawns in a fight. Defenders
 * join further back than attackers, so a gap in their line stays open for a moment without costing
 * them the walk from their base.
 */
public final class Muster {

  private Muster() {}

  /**
   * How reinforcements get to the front.
   *
   * @param depth how many chunks behind the nearest one the enemy could take they join
   * @param roads how far the walk from there is
   * @param rally the chunk they are to walk to; the front when there is none
   */
  public record Way(int depth, Roads roads, Optional<Tile> rally) {

    public Way(int depth, Roads roads) {
      this(depth, roads, Optional.empty());
    }
  }

  /**
   * The held chunk with the shortest walk to the rallying chunk, or else the one nearest the front,
   * that is far enough behind it with no enemy in it or beside it and a way on foot to the front,
   * and of those the shortest walk from it; nothing when the side should come from its base
   * instead.
   */
  public static Optional<Tile> ground(
      Conquest conquest, Side side, Map<Tile, Headcount> standing, Way way) {
    var depth = new HashMap<Tile, Integer>();
    var queue = new ArrayDeque<Tile>();
    var front = conquest.front(side.other());
    for (var tile : front) {
      depth.put(tile, 0);
      queue.add(tile);
    }
    while (!queue.isEmpty()) {
      var tile = queue.remove();
      for (var next : tile.neighbours()) {
        if (!conquest.holds(side, next) || depth.containsKey(next)) continue;
        depth.put(next, depth.getOrDefault(tile, 0) + 1);
        queue.add(next);
      }
    }
    return depth.entrySet().stream()
        .filter(entry -> entry.getValue() >= way.depth())
        .filter(entry -> quiet(entry.getKey(), side, standing))
        .filter(entry -> Double.isFinite(walk(entry.getKey(), front, way.roads())))
        .min(
            Comparator.<Map.Entry<Tile, Integer>>comparingDouble(
                    entry -> rallying(entry.getKey(), way))
                .thenComparing(Map.Entry::getValue)
                .thenComparingDouble(entry -> walk(entry.getKey(), front, way.roads()))
                .thenComparingInt(entry -> entry.getKey().x())
                .thenComparingInt(entry -> entry.getKey().z()))
        .map(Map.Entry::getKey);
  }

  /**
   * Where a player comes back: with their own squad, which waits for them in the rallying chunk,
   * unless that is the enemy's or there are enemies about; then where anybody else would.
   */
  public static Optional<Tile> rejoin(
      Conquest conquest, Side side, Map<Tile, Headcount> standing, Way way) {
    return way.rally()
        .filter(tile -> !conquest.holds(side.other(), tile) && quiet(tile, side, standing))
        .or(() -> ground(conquest, side, standing, way));
  }

  /** The walk from {@code tile} to where they rally, if they do. */
  private static double rallying(Tile tile, Way way) {
    return way.rally().isEmpty() ? 0 : way.roads().walk(tile, way.rally().orElseThrow());
  }

  private static double walk(Tile from, List<Tile> front, Roads roads) {
    return front.stream().mapToDouble(tile -> roads.walk(from, tile)).min().orElse(0);
  }

  /** Whether no enemy of {@code side} is in {@code tile} or beside it. */
  private static boolean quiet(Tile tile, Side side, Map<Tile, Headcount> standing) {
    return Stream.concat(Stream.of(tile), tile.neighbours().stream())
        .allMatch(near -> standing.getOrDefault(near, Headcount.NOBODY).of(side.other()) == 0);
  }
}
