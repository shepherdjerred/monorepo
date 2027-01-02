package com.shepherdjerred.thestorm.sndbots.domain.live;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.BlockPos;
import com.shepherdjerred.thestorm.sndbots.domain.map.BlockShape;
import com.shepherdjerred.thestorm.sndbots.domain.map.TestBlocks;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

/** What lies further away than a search keeps blocks for. */
final class FarSightTest {

  /**
   * Two long tunnels side by side, joined at x = {@code bend}. The first is closed at x = 100,
   * which is as near as it gets to anything further along the second.
   */
  private static TestBlocks tunnels(int bend) {
    return TestBlocks.empty(160, 12, 20)
        .fill(new BlockPos(0, 0, 0), new BlockPos(159, 11, 19), BlockShape.FULL)
        .fill(new BlockPos(bend, 3, 8), new BlockPos(100, 4, 8), BlockShape.PASSABLE)
        .fill(new BlockPos(bend, 3, 8), new BlockPos(bend, 4, 15), BlockShape.PASSABLE)
        .fill(new BlockPos(bend, 3, 15), new BlockPos(150, 4, 15), BlockShape.PASSABLE);
  }

  @ParameterizedTest
  @ValueSource(ints = {10, 30, 50})
  void aDeadEndLongerThanTheWindowIsLeftTheWayItCame(int bend) {
    var world = tunnels(bend);
    var search = new LocalSearch(world);
    var goal = new BlockPos(120, 3, 15);
    var lore = new Lore();
    var feet = new BlockPos(98, 3, 8).feet();
    for (var go = 1; go < 12; go++) {
      lore.toward(goal, Pace.WALKING, go);
      var path = search.find(world, SearchRequest.of(feet, Goal.at(goal)).with(lore));
      lore.learn(path.effort().lessons(), go);
      assertThat(path.effort().shutIn()).as("shut in at %s", feet).isFalse();
      assertThat(path.steps()).as("way on from %s", feet).isNotEmpty();
      if (path.complete()) return;
      feet = path.steps().getLast().waypoint().pos();
    }
    throw new AssertionError("still in the tunnel at " + feet);
  }

  @Test
  void aDropTooFarToSeeTheBottomOfIsNoWayOut() {
    var world =
        TestBlocks.ground(20, 60, 3)
            .fill(new BlockPos(5, 44, 5), new BlockPos(9, 44, 9), BlockShape.FULL);
    var request = SearchRequest.of(new BlockPos(7, 45, 7).feet(), Goal.at(new BlockPos(15, 3, 7)));
    var path = new LocalSearch(world).find(world, request);
    assertThat(path.effort().shutIn()).isTrue();
  }
}
