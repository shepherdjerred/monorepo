package com.shepherdjerred.thestorm.war.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

final class ConquestTest {

  private static final Tile WEST = new Tile(0, 0);
  private static final Tile MIDDLE = new Tile(1, 0);

  /** Four by one chunks, entered from the west: three win. */
  private static Conquest strip() {
    return new Conquest(
        List.of(WEST, MIDDLE, new Tile(2, 0), new Tile(3, 0)), List.of(WEST), 20, 0.5);
  }

  private static List<Conquest.Capture> stand(
      Conquest conquest, Tile tile, Headcount count, double seconds) {
    var captures = new ArrayList<Conquest.Capture>();
    for (var at = 0.0; at < seconds; at += 0.25) {
      captures.addAll(conquest.advance(Map.of(tile, count), 0.25));
    }
    return captures;
  }

  @Test
  void attackersTakeAChunkByOutnumberingForTwentySeconds() {
    var conquest = strip();
    assertThat(stand(conquest, WEST, new Headcount(2, 1), 19.75)).isEmpty();
    assertThat(stand(conquest, WEST, new Headcount(2, 1), 0.25))
        .containsExactly(new Conquest.Capture(WEST, Side.ATTACKERS));
    assertThat(conquest.holder(WEST)).contains(Side.ATTACKERS);
    assertThat(conquest.progress(WEST)).isZero();
  }

  @Test
  void aChunkBehindTheFrontCannotBeTaken() {
    var conquest = strip();
    assertThat(stand(conquest, MIDDLE, new Headcount(5, 0), 60)).isEmpty();
    stand(conquest, WEST, new Headcount(1, 0), 20);
    assertThat(conquest.front(Side.ATTACKERS)).containsExactly(MIDDLE);
    assertThat(stand(conquest, MIDDLE, new Headcount(1, 0), 20)).hasSize(1);
  }

  @Test
  void evenNumbersFreezeACaptureAndLeavingUndoesIt() {
    var conquest = strip();
    stand(conquest, WEST, new Headcount(1, 0), 10);
    stand(conquest, WEST, new Headcount(3, 3), 30);
    assertThat(conquest.progress(WEST)).isEqualTo(0.5);
    stand(conquest, WEST, new Headcount(0, 0), 5);
    assertThat(conquest.progress(WEST)).isEqualTo(0.25);
    stand(conquest, WEST, new Headcount(0, 2), 30);
    assertThat(conquest.progress(WEST)).isZero();
  }

  @Test
  void defendersTakeGroundBack() {
    var conquest = strip();
    stand(conquest, WEST, new Headcount(1, 0), 20);
    assertThat(conquest.open(Side.DEFENDERS, WEST)).isTrue();
    assertThat(stand(conquest, WEST, new Headcount(0, 1), 20))
        .containsExactly(new Conquest.Capture(WEST, Side.DEFENDERS));
    assertThat(conquest.held(Side.ATTACKERS)).isZero();
  }

  @Test
  void moreThanHalfWinsAndExactlyHalfDoesNot() {
    var conquest = strip();
    assertThat(conquest.needed()).isEqualTo(3);
    stand(conquest, WEST, new Headcount(1, 0), 20);
    stand(conquest, MIDDLE, new Headcount(1, 0), 20);
    assertThat(conquest.conquered()).isFalse();
    stand(conquest, new Tile(2, 0), new Headcount(1, 0), 20);
    assertThat(conquest.conquered()).isTrue();
  }

  @Test
  void somebodyJustOutsideTheBattlefieldBelongsToItsNearestChunk() {
    assertThat(strip().nearest(MIDDLE)).contains(MIDDLE);
    assertThat(strip().nearest(new Tile(1, 2))).contains(MIDDLE);
    assertThat(strip().nearest(new Tile(-9, 0))).isEmpty();
  }
}
