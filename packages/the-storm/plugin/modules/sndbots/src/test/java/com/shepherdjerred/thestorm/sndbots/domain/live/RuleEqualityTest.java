package com.shepherdjerred.thestorm.sndbots.domain.live;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.data.Offset.offset;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavGraph;
import com.shepherdjerred.thestorm.sndbots.domain.map.RandomWorlds;
import com.shepherdjerred.thestorm.sndbots.domain.world.Hop;
import com.shepherdjerred.thestorm.sndbots.domain.world.Waypoint;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.SplittableRandom;
import java.util.TreeSet;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

/**
 * The search moves exactly as the baked map says a body can: the same steps out of every cell, and
 * the same cheapest way between any two, over random worlds holding every block and every step.
 */
final class RuleEqualityTest {
  // Leaps cost nothing extra on some trips, so that they are worth making, and the usual on others.
  private static final List<Float> PREPARATIONS = List.of(0f, 7f, Pace.LEAP_PREPARATION);

  private record Edge(BlockPos to, Hop hop, float cost, int damage) {}

  @ParameterizedTest
  @EnumSource(RandomWorlds.Style.class)
  void everyCellHasTheSameStepsOut(RandomWorlds.Style style) {
    for (var seed = 0; seed < 60; seed++) {
      var world = RandomWorlds.world(style, new SplittableRandom(seed));
      var graph = RandomWorlds.graph(world);
      var space = new Workspace(world);
      var bounds = world.bounds();
      space.open(world, bounds.cell(bounds.volume() / 2));
      for (var index = 0; index < bounds.volume(); index++) {
        var cell = bounds.cell(index);
        var node = graph.nodeAt(cell);
        assertThat(space.footing.node(cell.x(), cell.y(), cell.z()))
            .as("%s %d: a body can stop at %s", style, seed, cell)
            .isEqualTo(node.isPresent());
        if (node.isEmpty()) continue;
        assertThat(live(space, cell))
            .as("%s %d: steps out of %s", style, seed, cell)
            .isEqualTo(baked(graph, node.getAsInt()));
      }
    }
  }

  private static List<Edge> live(Workspace space, BlockPos cell) {
    var moves = space.rules.at(cell.x(), cell.y(), cell.z()).all();
    var edges = new ArrayList<Edge>();
    for (var move = 0; move < moves.count(); move++)
      edges.add(
          new Edge(
              new BlockPos(moves.x(move), moves.y(move), moves.z(move)),
              moves.hop(move),
              moves.cost(move),
              moves.damage(move)));
    return edges;
  }

  private static List<Edge> baked(NavGraph graph, int node) {
    var edges = new ArrayList<Edge>();
    for (var edge = graph.edgeStart(node); edge < graph.edgeEnd(node); edge++)
      edges.add(
          new Edge(
              graph.cell(graph.edgeTarget(edge)),
              graph.edgeHop(edge),
              graph.edgeCost(edge),
              graph.edgeDamage(edge)));
    return edges;
  }

  @ParameterizedTest
  @EnumSource(RandomWorlds.Style.class)
  void theCheapestWayIsTheSameAndWalkedTheSameWay(RandomWorlds.Style style) {
    var found = 0;
    for (var seed = 0; seed < 60; seed++) {
      var random = new SplittableRandom(1000 + seed);
      var world = RandomWorlds.world(style, random);
      var graph = RandomWorlds.graph(world);
      if (graph.nodeCount() == 0) continue;
      var search = new LocalSearch(world);
      for (var trip = 0; trip < 12; trip++) {
        float preparation = PREPARATIONS.get(trip % PREPARATIONS.size());
        var from = random.nextInt(graph.nodeCount());
        var to = random.nextInt(graph.nodeCount());
        var motion =
            new NavGraph.EdgeMotion(
                edge -> graph.edgeCost(edge) + (graph.edgeHop(edge) == Hop.LEAP ? preparation : 0),
                edge -> !graph.unheldClimbDiagonal(edge),
                1);
        var weights = new NavGraph.PathWeights(node -> 0, edge -> 0, motion);
        var expected = graph.weightedPath(from, to, weights, graph.workspace());
        var actual = search.find(world, trip(graph, new int[] {from, to}, preparation));
        assertThat(actual.complete())
            .as("%s %d: %s to %s", style, seed, graph.cell(from), graph.cell(to))
            .isEqualTo(expected.isPresent());
        if (expected.isEmpty()) continue;
        found++;
        assertThat(actual.cost()).isCloseTo(expected.orElseThrow().path().cost(), offset(0.01));
        followsTheMap(graph, from, actual);
      }
    }
    assertThat(found).as("trips that could be made").isGreaterThan(50);
  }

  private static SearchRequest trip(NavGraph graph, int[] ends, float preparation) {
    return SearchRequest.of(graph.feet(ends[0]), Goal.at(graph.cell(ends[1])))
        .withBudget(1_000_000)
        .with(
            new Abilities(
                new Pace(false, true, preparation),
                new Abilities.Injury(10_000, 0),
                Optional.empty()));
  }

  /** Each step's waypoint is the one the map gives for the same edge, launch and landing too. */
  private static void followsTheMap(NavGraph graph, int from, LivePath path) {
    var node = from;
    for (var step : path.steps()) {
      var waypoints = new TreeSet<Integer>();
      var next = graph.nodeAt(step.cell()).orElseThrow();
      var matches = new ArrayList<Waypoint>();
      for (var edge = graph.edgeStart(node); edge < graph.edgeEnd(node); edge++) {
        if (graph.edgeTarget(edge) != next) continue;
        waypoints.add(edge);
        matches.add(graph.waypoint(edge, node));
      }
      assertThat(matches).as("%d edges to %s", waypoints.size(), step).contains(step.waypoint());
      node = next;
    }
  }
}
