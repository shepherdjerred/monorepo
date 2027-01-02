package com.shepherdjerred.thestorm.sndbots.domain.map;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.reflex.MovementMotor;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.BitSet;
import java.util.Comparator;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Optional;
import java.util.OptionalInt;
import java.util.PriorityQueue;

/**
 * Every way on foot over some ground, to hold bots against: what is the best anybody could do? It
 * takes the same steps as the bots' own maps, and searches without a limit. Across level ground it
 * also goes straight in any direction, where a map only knows eight.
 */
public final class Footways {

  private static final double WALK_TICKS = NavGraph.WALK_COST;
  private static final double SPRINT_TICKS = 1 / MovementMotor.SPRINT_SPEED;
  private static final int TICKS_PER_SECOND = 20;

  /** Has a walk preferred to a leap that is no quicker. */
  private static final double TIE = 1e-6;

  /** A fall that costs this much health kills. */
  private static final int DEADLY = 20;

  /** How far one straight stretch goes; further ones add less than half a percent. */
  private static final int STRIDE = 5;

  private static final double HALF_WIDTH = 0.3;
  private static final int SAMPLES_PER_BLOCK = 32;
  private static final double[][] FOOTPRINT = {{0, 0}, {-1, -1}, {-1, 1}, {1, -1}, {1, 1}};
  private static final List<Stretch> STRETCHES = stretches();

  /**
   * The best anybody could do.
   *
   * @param blocks how long the shortest way is, up and down not counted
   * @param seconds how long the quickest takes at a sprint that never lets up
   * @param way the quickest, without the place it starts from
   */
  public record Best(double blocks, double seconds, List<Step> way) {}

  /** One step of a way: to where, and how. */
  public record Step(Vec3 pos, Hop hop) {}

  /** A straight walk to a cell beyond the next, and the cells a body touches on the way. */
  private record Stretch(int dx, int dz, double length, List<BlockPos> touched) {}

  private final NavGraph graph;

  /** The nodes that are level, solid ground nothing slows a body on. */
  private final BitSet firm = new BitSet();

  private Footways(BlockClassification blocks, NavGraph graph) {
    this.graph = graph;
    for (var node = 0; node < graph.nodeCount(); node++) {
      var cell = graph.cell(node);
      firm.set(
          node,
          blocks.shape(cell.x(), cell.y() - 1, cell.z()).standable()
              && !blocks.shape(cell.x(), cell.y(), cell.z()).swim()
              && !blocks.slowsMovement(cell.x(), cell.y(), cell.z()));
    }
  }

  /** The ways over {@code blocks} as they are now, whatever becomes of them later. */
  public static Footways over(BlockClassification blocks) {
    return new Footways(blocks, NavGraphBuilder.build(blocks));
  }

  private static List<Stretch> stretches() {
    var stretches = new ArrayList<Stretch>();
    for (var dx = -STRIDE; dx <= STRIDE; dx++) {
      for (var dz = -STRIDE; dz <= STRIDE; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) > 1 && divisor(dx, dz) == 1) {
          stretches.add(new Stretch(dx, dz, Math.hypot(dx, dz), touched(dx, dz)));
        }
      }
    }
    return List.copyOf(stretches);
  }

  private static int divisor(int one, int other) {
    return other == 0 ? Math.abs(one) : divisor(other, one % other);
  }

  private static List<BlockPos> touched(int dx, int dz) {
    var touched = new LinkedHashSet<BlockPos>();
    var samples = SAMPLES_PER_BLOCK * STRIDE;
    for (var n = 0; n <= samples; n++) {
      for (var corner : FOOTPRINT) {
        var x = 0.5 + (double) dx * n / samples + corner[0] * HALF_WIDTH;
        var z = 0.5 + (double) dz * n / samples + corner[1] * HALF_WIDTH;
        touched.add(new BlockPos((int) Math.floor(x), 0, (int) Math.floor(z)));
      }
    }
    return List.copyOf(touched);
  }

  /** The best way from {@code from} to {@code to}; empty when there is none on foot. */
  public Optional<Best> best(Vec3 from, Vec3 to) {
    var start = under(from);
    var end = under(to);
    if (start.isEmpty() || end.isEmpty()) return Optional.empty();
    var shortest = search(start.getAsInt(), end.getAsInt(), Measure.BLOCKS);
    return search(start.getAsInt(), end.getAsInt(), Measure.TICKS)
        .map(quickest ->
            new Best(
                shortest.orElseThrow().through(),
                quickest.through() / TICKS_PER_SECOND,
                way(quickest)));
  }

  private List<Step> way(Open end) {
    var way = new ArrayList<Step>();
    for (var at = Optional.of(end); at.orElseThrow().before().isPresent(); ) {
      var step = at.orElseThrow();
      way.add(new Step(graph.feet(step.node()), step.hop()));
      at = step.before();
    }
    return List.copyOf(way.reversed());
  }

  /** Whether there is any way on foot from {@code from} to {@code to}. */
  public boolean joined(Vec3 from, Vec3 to) {
    var start = under(from);
    var end = under(to);
    return start.isPresent()
        && end.isPresent()
        && search(start.getAsInt(), end.getAsInt(), Measure.BLOCKS).isPresent();
  }

  /** Where a body at {@code feet} stands, or will once it has come down. */
  private OptionalInt under(Vec3 feet) {
    for (var corner : FOOTPRINT) {
      var cell = BlockPos.of(feet.plus(corner[0] * HALF_WIDTH, 0.001, corner[1] * HALF_WIDTH));
      var node = graph.nodeAt(cell);
      if (node.isPresent()) return node;
    }
    var cell = BlockPos.of(feet);
    while (graph.bounds().contains(cell) && graph.nodeAt(cell).isEmpty()) cell = cell.down();
    return graph.nodeAt(cell);
  }

  /** What a way is the least of. */
  private enum Measure {
    BLOCKS,
    TICKS;

    double level(double length) {
      return this == BLOCKS ? length : length * SPRINT_TICKS;
    }

    /**
     * A step of the map's. The map walks where this sprints; and no leap is quicker than sprinting
     * as far, or the quickest way down any street would be to hop.
     */
    double step(Hop hop, double ticks, double length) {
      if (this == BLOCKS) return length;
      if (hop == Hop.WALK) return level(length);
      var saved = hop == Hop.DROP ? WALK_TICKS - SPRINT_TICKS : 0;
      return Math.max(level(length) + TIE, ticks - saved);
    }
  }

  /** Having got to a node, and how. */
  private record Open(int node, double through, Hop hop, Optional<Open> before) {}

  /** Having got somewhere, and the least it can come to from there. */
  private record Hope(Open at, double least) {}

  /** The way with the least of {@code measure} between two nodes. */
  private Optional<Open> search(int from, int to, Measure measure) {
    var least = new double[graph.nodeCount()];
    Arrays.fill(least, Double.POSITIVE_INFINITY);
    var open = new PriorityQueue<Hope>(Comparator.comparingDouble(Hope::least));
    least[from] = 0;
    open.add(new Hope(new Open(from, 0, Hop.WALK, Optional.empty()), 0));
    while (!open.isEmpty()) {
      var next = open.remove().at();
      if (next.node() == to) return Optional.of(next);
      if (next.through() > least[next.node()]) continue;
      for (var step : steps(next, measure)) {
        if (step.through() >= least[step.node()]) continue;
        least[step.node()] = step.through();
        open.add(new Hope(step, step.through() + measure.level(apart(step.node(), to))));
      }
    }
    return Optional.empty();
  }

  private double apart(int one, int other) {
    return graph.feet(one).horizontalDistance(graph.feet(other));
  }

  private List<Open> steps(Open from, Measure measure) {
    var steps = new ArrayList<Open>();
    var node = from.node();
    var before = Optional.of(from);
    // Walks come first, for of two ways as good the first is kept.
    var cell = graph.cell(node);
    for (var stretch : STRETCHES) {
      var target = graph.nodeAt(cell.offset(stretch.dx(), 0, stretch.dz()));
      if (target.isEmpty() || !level(cell, stretch)) continue;
      var through = from.through() + measure.level(stretch.length());
      steps.add(new Open(target.getAsInt(), through, Hop.WALK, before));
    }
    for (var edge = graph.edgeStart(node); edge < graph.edgeEnd(node); edge++) {
      if (graph.edgeDamage(edge) >= DEADLY) continue;
      var target = graph.edgeTarget(edge);
      var hop = graph.edgeHop(edge);
      var cost = measure.step(hop, graph.edgeCost(edge), apart(node, target));
      steps.add(new Open(target, from.through() + cost, hop, before));
    }
    return steps;
  }

  private boolean level(BlockPos from, Stretch stretch) {
    for (var offset : stretch.touched()) {
      var cell = from.offset(offset.x(), 0, offset.z());
      var node = graph.nodeAt(cell);
      if (node.isEmpty() || !firm.get(node.getAsInt())) return false;
    }
    return true;
  }
}
