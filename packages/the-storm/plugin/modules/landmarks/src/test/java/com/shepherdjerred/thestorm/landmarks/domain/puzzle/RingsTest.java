package com.shepherdjerred.thestorm.landmarks.domain.puzzle;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Random;
import org.junit.jupiter.api.Test;

final class RingsTest {

  /** From the first ring to the last, every puzzle is solved without one turn to spare. */
  @Test
  void everyPuzzleCanBeSolvedFromTheFirstRingOn() {
    for (var seed = 0; seed < 200; seed++) {
      var rings = new Rings(new Rings.Size(3, 6, 0), new Random(seed));
      assertThat(rings.left()).isBetween(3, 15);
      var last = Rings.Turned.TURNED;
      for (var k = 0; k < 3; k++) {
        while (last == Rings.Turned.TURNED && !rings.now().get(k).equals(rings.sky().get(k))) {
          last = rings.turn(k);
        }
      }
      assertThat(last).as("seed %d", seed).isEqualTo(Rings.Turned.MATCHED);
      assertThat(rings.matched()).isEqualTo(3);
    }
  }

  @Test
  void aRingTurnsTheNextOneWithIt() {
    var rings = new Rings(new Rings.Size(3, 6, 4), new Random(5));
    var before = rings.now();
    rings.turn(0);
    assertThat(rings.now())
        .containsExactly((before.get(0) + 1) % 6, (before.get(1) + 1) % 6, before.get(2));
  }

  /** The first ring is never right at the start, and turning only the last one never fixes it. */
  @Test
  void tooManyTurnsMakeTheRingsSlipToAnotherPuzzle() {
    var rings = new Rings(new Rings.Size(3, 6, 4), new Random(5));
    while (rings.left() > 1) assertThat(rings.turn(2)).isEqualTo(Rings.Turned.TURNED);
    assertThat(rings.turn(2)).isEqualTo(Rings.Turned.SLIPPED);
    assertThat(rings.left()).isGreaterThanOrEqualTo(7);
    assertThat(rings.matched()).isLessThan(3);
  }
}
