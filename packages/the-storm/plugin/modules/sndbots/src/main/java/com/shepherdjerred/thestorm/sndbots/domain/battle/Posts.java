package com.shepherdjerred.thestorm.sndbots.domain.battle;

import com.shepherdjerred.thestorm.sndbots.app.battle.Cell;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavArtifact;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavGraph;
import com.shepherdjerred.thestorm.sndbots.domain.map.WalkCosts;
import com.shepherdjerred.thestorm.sndbots.domain.map.Workshare;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Where to stand in each chunk of a battlefield. A chunk's cells are ranked by how little a walk
 * from one base to the other through them costs, which puts streets and squares ahead of roofs,
 * attics and the caves underneath; the posts are spread over the better half.
 */
public final class Posts {

  /** How many posts a chunk gets at most. */
  static final int PER_CELL = 10;

  /** A chunk with less room than this for a body to stand in is not worth fighting over. */
  static final int MIN_ROOM = 16;

  /** How far inside its chunk a post stays, so a bot shifting about it does not leave. */
  private static final int MARGIN = 3;

  private static final int CHUNK = 16;

  private Posts() {}

  private record Node(int index, Vec3 feet, double detour) {}

  /**
   * The chunks that can be fought over.
   *
   * @param posts where to stand in each, the best place first
   * @param walks what walking from each chunk's best post to every other's costs, in blocks walked
   */
  public record Ground(Map<Cell, List<Vec3>> posts, Map<Cell, Map<Cell, Double>> walks) {

    public Ground {
      posts = Map.copyOf(posts);
      walks = Map.copyOf(walks);
    }
  }

  /** The chunks of {@code nav} that can be fought over. */
  public static Ground of(NavArtifact nav) {
    return of(nav, Workshare.ALONE);
  }

  /** {@link #of(NavArtifact)} with the walks between chunks shared out; the same ground. */
  public static Ground of(NavArtifact nav, Workshare work) {
    var graph = nav.graph();
    var anchors = nav.anchors();
    if (anchors.length != 2) {
      throw new IllegalArgumentException("both bases need their own ground to stand on");
    }
    if (!graph.reachable(anchors[0], anchors[1]) || !graph.reachable(anchors[1], anchors[0])) {
      throw new IllegalArgumentException("no way to walk between the two bases and back");
    }
    var reached = graph.reachableFromAll(anchors);
    var returns = graph.reaching(nav.sites(), nav::anchors, false);
    var first = graph.costsFrom(anchors[0]);
    var second = graph.costsFrom(anchors[1]);
    var nodes = new HashMap<Cell, List<Node>>();
    for (var node = reached.nextSetBit(0); node >= 0; node = reached.nextSetBit(node + 1)) {
      var cell = graph.cell(node);
      if (!returns.test(node) || graph.climbable(node) || graph.water().contains(cell)) continue;
      nodes
          .computeIfAbsent(Cell.at(cell.x(), cell.z()), ignored -> new ArrayList<>())
          .add(new Node(node, graph.feet(node), (double) first[node] + second[node]));
    }
    var posts = new HashMap<Cell, List<Vec3>>();
    var middles = new HashMap<Cell, Integer>();
    nodes.forEach((cell, room) -> {
      if (room.size() < MIN_ROOM) return;
      var chosen = spread(room);
      posts.put(cell, chosen.stream().map(Node::feet).toList());
      middles.put(cell, chosen.getFirst().index());
    });
    return new Ground(posts, walks(graph, middles, work));
  }

  private static Map<Cell, Map<Cell, Double>> walks(
      NavGraph graph, Map<Cell, Integer> middles, Workshare work) {
    var costs = new WalkCosts(graph);
    var starts = List.copyOf(middles.entrySet());
    var rows = new ConcurrentHashMap<Cell, Map<Cell, Double>>();
    work.each(
        starts.size(),
        index -> {
          var start = starts.get(index);
          var from = costs.from(start.getValue());
          var row = new HashMap<Cell, Double>();
          middles.forEach((to, end) -> row.put(to, (double) from[end]));
          rows.put(start.getKey(), Map.copyOf(row));
        });
    return rows;
  }

  /** Posts far from one another among the better half of {@code room}, the best one first. */
  private static List<Node> spread(List<Node> room) {
    var ranked =
        room.stream()
            .sorted(
                Comparator.comparingDouble(Node::detour)
                    .thenComparingDouble(node -> node.feet().x())
                    .thenComparingDouble(node -> node.feet().z())
                    .thenComparingDouble(node -> node.feet().y()))
            .toList();
    var better = ranked.subList(0, Math.max(MIN_ROOM, ranked.size() / 2));
    var inner = better.stream().filter(node -> inside(node.feet())).toList();
    var candidates = inner.isEmpty() ? better : inner;
    var chosen = new ArrayList<Node>();
    chosen.add(candidates.getFirst());
    while (chosen.size() < Math.min(PER_CELL, candidates.size())) {
      chosen.add(
          candidates.stream()
              .max(Comparator.comparingDouble(candidate -> nearest(candidate, chosen)))
              .orElseThrow());
    }
    return List.copyOf(chosen);
  }

  private static double nearest(Node node, List<Node> chosen) {
    return chosen.stream()
        .mapToDouble(other -> node.feet().distanceSquared(other.feet()))
        .min()
        .orElseThrow();
  }

  private static boolean inside(Vec3 feet) {
    return inside(feet.x()) && inside(feet.z());
  }

  private static boolean inside(double block) {
    var local = Math.floorMod((int) Math.floor(block), CHUNK);
    return local >= MARGIN && local < CHUNK - MARGIN;
  }
}
