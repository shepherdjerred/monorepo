package com.shepherdjerred.thestorm.sndbots.domain.map;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import java.util.Arrays;
import org.junit.jupiter.api.Test;

final class IslandsTest {
  private static final NavGraph OPEN = SyntheticMap.bake().graph();
  private static final Vec3 WEST = new Vec3(5.5, 1, 9.5);
  private static final Vec3 EAST = new Vec3(26.5, 1, 6.5);

  /** {@link #OPEN} without any way from one half to the other. */
  private static NavGraph halves() {
    var nodes = OPEN.nodeCount();
    var cells = new int[nodes];
    var start = new int[nodes + 1];
    var to = new int[OPEN.edgeCount()];
    var cost = new float[OPEN.edgeCount()];
    var kept = 0;
    for (var node = 0; node < nodes; node++) {
      cells[node] = OPEN.cellIndex(node);
      for (var edge = OPEN.edgeStart(node); edge < OPEN.edgeEnd(node); edge++) {
        var target = OPEN.edgeTarget(edge);
        if (west(node) != west(target)) continue;
        to[kept] = target;
        cost[kept++] = OPEN.edgeCost(edge);
      }
      start[node + 1] = kept;
    }
    return new NavGraph(
        OPEN.bounds(),
        cells,
        new NavGraph.Topology(start, Arrays.copyOf(to, kept)),
        new NavGraph.EdgeData(new byte[kept], Arrays.copyOf(cost, kept)));
  }

  private static boolean west(int node) {
    return OPEN.cell(node).x() < SyntheticMap.WALL_X;
  }

  @Test
  void placesWithAWayBetweenThemAreNotApart() {
    assertThat(new Islands(OPEN).apart(WEST, EAST)).isFalse();
  }

  @Test
  void placesWithNoneAre() {
    var islands = new Islands(halves());
    assertThat(islands.apart(WEST, EAST)).isTrue();
    assertThat(islands.apart(WEST, WEST.plus(2, 0, 3))).isFalse();
  }

  @Test
  void ofGroundItDoesNotKnowTheMapSaysNothing() {
    assertThat(new Islands(halves()).apart(WEST, EAST.plus(0, 5, 0))).isFalse();
  }

  @Test
  void theNearestGroundOnTheLargestOfThemIsFound() {
    var islands = new Islands(halves());
    var large = islands.ashore(WEST, 40, cell -> true).orElseThrow();
    var other = islands.ashore(EAST, 40, cell -> true).orElseThrow();
    assertThat(large.x() < SyntheticMap.WALL_X).isEqualTo(other.x() < SyntheticMap.WALL_X);
    var home = large.feet().distance(WEST) < 1 ? WEST : EAST;
    var here = islands.ashore(home, 40, cell -> true).orElseThrow();
    assertThat(here).isEqualTo(BlockPos.of(home));
    assertThat(islands.ashore(home, 40, cell -> !cell.equals(here)).orElseThrow().feet())
        .satisfies(next -> assertThat(next.distance(here.feet())).isBetween(0.9, 1.5));
    assertThat(islands.ashore(home, 40, cell -> false)).isEmpty();
  }
}
