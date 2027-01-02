package com.shepherdjerred.thestorm.sndbots.domain.battle;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.FlowField;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavGraph;
import com.shepherdjerred.thestorm.sndbots.domain.map.SyntheticMap;
import com.shepherdjerred.thestorm.sndbots.domain.map.WaysIn;
import org.junit.jupiter.api.Test;

/** What the map as it was made says of the way, over a wall with its only door in the middle. */
final class GuidesTest {
  private static final NavGraph MAP = SyntheticMap.bake().graph();
  private static final Vec3 EAST = new Vec3(20.5, 1, 5.5);

  private final Guides guides = new Guides(MAP);

  @Test
  void aWayRoundAWallIsAsLongAsItIsOnTheMap() {
    var guide = guides.to(EAST, EAST, () -> true).orElseThrow();
    var straight = 8 * NavGraph.WALK_COST;
    assertThat(guide.ticks(28, 1, 5)).isBetween(straight / 2.0, (double) straight);
    assertThat(guide.ticks(12, 1, 5)).as("by the door").isGreaterThan(2 * straight);
  }

  @Test
  void onRubbleItIsWhatItWasBelowAndWhereNobodyCouldStandItSaysNothing() {
    var guide = guides.to(EAST, EAST, () -> true).orElseThrow();
    assertThat(guide.ticks(12, 3, 5)).isEqualTo(guide.ticks(12, 1, 5)).isPositive();
    assertThat(guide.ticks(-9, 1, 5)).as("off the map").isZero();
    assertThat(guides.to(EAST, new Vec3(90, 1, 90), () -> true)).isEmpty();
  }

  @Test
  void onlyWorkingOneOutTakesTime() {
    assertThat(guides.to(EAST, EAST, () -> false)).isEmpty();
    assertThat(guides.to(EAST, EAST, () -> true)).isPresent();
    assertThat(guides.to(EAST, EAST, () -> false)).as("known by now").isPresent();
  }

  @Test
  void waysInAreTheGraphsOwn() {
    var goal = MAP.nearestNodeWithin(EAST, 1).orElseThrow();
    assertThat(new WaysIn(MAP).to(goal)).isEqualTo(FlowField.toward(MAP, goal).distance());
  }
}
