package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import java.util.Comparator;
import java.util.Optional;
import java.util.function.Predicate;
import java.util.stream.IntStream;
import java.util.stream.Stream;

/** Which places of a map have no way between them, not even one that only goes down. */
public final class Islands {
  /** How far from where a body stands its ground on the map may be. */
  private static final int SNAP = 1;

  private final NavGraph graph;
  private final int[] parent;

  /** The largest of them. */
  private final int mainland;

  public Islands(NavGraph graph) {
    this.graph = graph;
    parent = new int[graph.nodeCount()];
    for (var node = 0; node < parent.length; node++) parent[node] = node;
    for (var node = 0; node < parent.length; node++)
      for (var edge = graph.edgeStart(node); edge < graph.edgeEnd(node); edge++)
        parent[root(node)] = root(graph.edgeTarget(edge));
    for (var node = 0; node < parent.length; node++) parent[node] = root(node);
    mainland = largest();
  }

  private int largest() {
    var sizes = new int[parent.length];
    var most = -1;
    for (var node : parent) {
      sizes[node]++;
      if (most < 0 || sizes[node] > sizes[most]) most = node;
    }
    return most;
  }

  private int root(int node) {
    var at = node;
    while (parent[at] != at) {
      parent[at] = parent[parent[at]];
      at = parent[at];
    }
    return at;
  }

  /**
   * The cell of the largest of them that {@code fits} and is nearest to {@code place} across the
   * ground, up to {@code most} away.
   */
  public Optional<BlockPos> ashore(Vec3 place, int most, Predicate<BlockPos> fits) {
    var middle = BlockPos.of(place);
    return IntStream.rangeClosed(0, most)
        .boxed()
        .flatMap(away -> ring(middle, away))
        .flatMap(this::column)
        .filter(fits)
        .findFirst();
  }

  private static Stream<BlockPos> ring(BlockPos middle, int away) {
    return IntStream.rangeClosed(-away, away)
        .boxed()
        .flatMap(dx ->
            IntStream.rangeClosed(-away, away)
                .filter(dz -> Math.max(Math.abs(dx), Math.abs(dz)) == away)
                .mapToObj(dz -> middle.offset(dx, 0, dz)));
  }

  /** The cells of the mainland above and below {@code cell}, the nearest to it first. */
  private Stream<BlockPos> column(BlockPos cell) {
    var bounds = graph.bounds();
    var low = bounds.origin().y();
    return IntStream.range(low, low + bounds.sizeY())
        .mapToObj(y -> new BlockPos(cell.x(), y, cell.z()))
        .filter(at -> graph.nodeAt(at).stream().anyMatch(node -> parent[node] == mainland))
        .sorted(Comparator.comparingInt(at -> Math.abs(at.y() - cell.y())));
  }

  /** Whether the map knows both places, and knows no way between them. */
  public boolean apart(Vec3 from, Vec3 to) {
    var here = graph.nearestNodeWithin(from, SNAP);
    var there = graph.nearestNodeWithin(to, SNAP);
    return here.isPresent()
        && there.isPresent()
        && parent[here.getAsInt()] != parent[there.getAsInt()];
  }
}
