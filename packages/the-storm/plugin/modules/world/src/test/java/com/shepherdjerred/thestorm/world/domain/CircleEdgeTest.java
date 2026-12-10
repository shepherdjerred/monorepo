package com.shepherdjerred.thestorm.world.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;

import org.junit.jupiter.api.Test;

final class CircleEdgeTest {

  private final CircleEdge edge = new CircleEdge("map2", 0, 0, 1000);

  @Test
  void theDiscIsRoundNotSquare() {
    assertThat(edge.contains(999, 0)).isTrue();
    assertThat(edge.contains(0, -1000)).isTrue();
    assertThat(edge.contains(800, 800)).as("a square border's corner").isFalse();
    assertThat(edge.contains(700, 700)).isTrue();
  }

  @Test
  void inwardPullsAlongTheRadiusToTheMargin() {
    var column = edge.inward(3000, 4000, 4);
    assertThat(column.x()).isCloseTo(597.6, within(1e-9));
    assertThat(column.z()).isCloseTo(796.8, within(1e-9));
    assertThat(edge.contains(column.x(), column.z())).isTrue();
    assertThat(edge.inward(0, 0, 4)).isEqualTo(new CircleEdge.Column(0, 0));
  }

  @Test
  void aCircleBorderIsOnlyEnforcedWhenTheShapeIsCircle() {
    assertThat(new WorldBorderSpec("map2", 0, 0, 2000, "circle").circle()).contains(edge);
    assertThat(new WorldBorderSpec("frontier", 0, 0, 7000, "square").circle()).isEmpty();
    assertThatThrownBy(() -> edge.inward(1, 1, 1000)).isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void movesMayEndInsideOrComeBackButNeverGoFartherOut() {
    assertThat(edge.allows(990, 0, 999.5, 0)).isTrue();
    assertThat(edge.allows(999.9, 0, 1000, 0)).as("the exact radius").isTrue();
    assertThat(edge.allows(999.9, 0, 1000.1, 0))
        .as("crossing inside one block is still crossing")
        .isFalse();
    assertThat(edge.allows(1000.5, 0, 1000.2, 0)).as("walking back in from outside").isTrue();
    assertThat(edge.allows(1000.5, 0, 1000.5, 0)).as("standing still outside").isTrue();
    assertThat(edge.allows(1000.5, 0, 1000.6, 0)).as("walking farther out").isFalse();
    assertThat(edge.distanceToEdge(600, 800)).isZero();
    assertThat(edge.distanceToEdge(0, -990)).isCloseTo(10, within(1e-9));
    assertThat(edge.distanceToEdge(0, 1010)).isCloseTo(-10, within(1e-9));
  }

  @Test
  void aWallHoldsThePlayerAndNeverReachesPastTheDiscNearThem() {
    var circles =
        java.util.List.of(
            new CircleEdge("frontier", 0, 0, 8000),
            new CircleEdge("creative", 0, 0, 1500),
            new CircleEdge("offset", 250, -400, 40));
    for (var circle : circles) {
      for (var degrees = 0.0; degrees < 360; degrees += 7.5) {
        for (var inside : new double[] {circle.radius() * 0.2, 30, 1, 0.35, 0.01}) {
          var depth = Math.min(inside, circle.radius() - 1);
          var angle = Math.toRadians(degrees);
          var distance = circle.radius() - depth;
          var x = circle.centerX() + distance * Math.cos(angle);
          var z = circle.centerZ() + distance * Math.sin(angle);
          var wall = circle.wall(x, z, 0.35);
          assertThat(wall.contains(x, z))
              .as("%s at %s degrees, %s in", circle.world(), degrees, depth)
              .isTrue();
          assertThat(wall.size()).isGreaterThan(2 * circle.radius());
          assertThat(escapes(circle, wall, x, z))
              .as("%s at %s degrees, %s in", circle.world(), degrees, depth)
              .isZero();
        }
      }
    }
  }

  /**
   * Columns the wall admits within 64 blocks of the player that are outside the disc: anywhere in
   * the player's quadrant, or by more than a hair across an axis, where the next move flips the
   * corner over.
   */
  private static int escapes(CircleEdge circle, CircleEdge.Wall wall, double x, double z) {
    var player = new CircleEdge.Column(x, z);
    var escapes = 0;
    for (var ox = -64.0; ox <= 64; ox += 0.5) {
      for (var oz = -64.0; oz <= 64; oz += 0.5) {
        var column = new CircleEdge.Column(x + ox, z + oz);
        if (wall.contains(column.x(), column.z()) && escapes(circle, player, column)) {
          escapes++;
        }
      }
    }
    return escapes;
  }

  private static boolean escapes(
      CircleEdge circle, CircleEdge.Column player, CircleEdge.Column column) {
    var sameQuadrant =
        side(player.x() - circle.centerX()) == side(column.x() - circle.centerX())
            && side(player.z() - circle.centerZ()) == side(column.z() - circle.centerZ());
    var outside = circle.distanceToEdge(column.x(), column.z());
    var near = Math.hypot(column.x() - player.x(), column.z() - player.z()) <= 1;
    return sameQuadrant ? outside < -1e-6 : near && outside < -0.05;
  }

  /** The wall's quadrant convention: an axis belongs to its positive side. */
  private static int side(double offset) {
    return offset < 0 ? -1 : 1;
  }

  @Test
  void aWallLeavesRoomAlongTheEdgeAndStopsAtIt() {
    var frontier = new CircleEdge("frontier", 0, 0, 8000);
    var east = frontier.wall(7990, 0, 0.35);
    var half = east.size() / 2;
    assertThat(east.centerX() + half)
        .as("the east wall sits on the circle")
        .isCloseTo(8000, within(0.5));
    assertThat(east.centerZ() + half).as("room to walk along the edge").isGreaterThan(9);
    var diagonal = frontier.wall(5650, 5650, 0.35);
    var halfDiagonal = diagonal.size() / 2;
    var corner = Math.hypot(diagonal.centerX() + halfDiagonal, diagonal.centerZ() + halfDiagonal);
    assertThat(corner).as("the corner is on the circle").isCloseTo(8000, within(1e-6));
    var west = frontier.wall(-7999.9, 0, 0.35);
    assertThat(west.centerX() - west.size() / 2).isCloseTo(-8000, within(0.5));
    assertThatThrownBy(() -> frontier.wall(0, 0, 8000))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
