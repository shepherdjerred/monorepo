package com.shepherdjerred.thestorm.world.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class EdgeWallsTest {

  private static final Optional<CircleEdge> FRONTIER =
      Optional.of(new CircleEdge("frontier", 0, 0, 8000));
  private static final UUID ALICE = UUID.fromString("00000000-0000-0000-0000-00000000a11c");

  private final EdgeWalls walls = new EdgeWalls();

  @Test
  void showsAWallOnlyNearTheEdge() {
    assertThat(walls.at(ALICE, FRONTIER, 7000, 0)).isEmpty();
    var change = walls.at(ALICE, FRONTIER, 7960, 0);
    assertThat(change).containsInstanceOf(EdgeWalls.Show.class);
  }

  @Test
  void resendsOnlyOnceTheWallMoves() {
    assertThat(walls.at(ALICE, FRONTIER, 7990, 0)).isPresent();
    assertThat(walls.at(ALICE, FRONTIER, 7990.1, 0.1)).as("a small step").isEmpty();
    assertThat(walls.at(ALICE, FRONTIER, 7980, 400)).as("along the edge").isPresent();
    assertThat(walls.at(ALICE, FRONTIER, 7955, 400)).isPresent();
    assertThat(walls.at(ALICE, FRONTIER, 7954, 400))
        .as("a step far from the edge moves the wall less than it matters")
        .isEmpty();
  }

  @Test
  void clearsPastTheHideDistanceNotTheShowDistance() {
    assertThat(walls.at(ALICE, FRONTIER, 7960, 0)).isPresent();
    assertThat(walls.at(ALICE, FRONTIER, 7945, 0))
        .as("between show and hide")
        .isNotEqualTo(Optional.of(new EdgeWalls.Clear()));
    assertThat(walls.at(ALICE, FRONTIER, 7900, 0)).contains(new EdgeWalls.Clear());
    assertThat(walls.at(ALICE, FRONTIER, 7800, 0)).as("already cleared").isEmpty();
  }

  @Test
  void aWorldWithoutACircleClearsAShownWall() {
    assertThat(walls.at(ALICE, FRONTIER, 7990, 0)).isPresent();
    assertThat(walls.at(ALICE, Optional.empty(), 7990, 0)).contains(new EdgeWalls.Clear());
    assertThat(walls.at(ALICE, Optional.empty(), 7990, 0)).isEmpty();
  }

  @Test
  void resetAlwaysResendsOrClearsWhatTheClientMayHaveLost() {
    assertThat(walls.reset(ALICE, FRONTIER, 0, 0)).as("nothing shown, nothing near").isEmpty();
    assertThat(walls.at(ALICE, FRONTIER, 7990, 0)).isPresent();
    assertThat(walls.reset(ALICE, FRONTIER, 7990, 0))
        .as("same spot after a world change")
        .containsInstanceOf(EdgeWalls.Show.class);
    assertThat(walls.reset(ALICE, FRONTIER, 0, 0)).contains(new EdgeWalls.Clear());
    walls.at(ALICE, FRONTIER, 7990, 0);
    walls.forget(ALICE);
    assertThat(walls.at(ALICE, FRONTIER, 7990, 0))
        .as("a player who left starts fresh")
        .containsInstanceOf(EdgeWalls.Show.class);
  }
}
