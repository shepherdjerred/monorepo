package com.shepherdjerred.thestorm.skylands.domain.isles;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

final class TurnTest {
  @ParameterizedTest
  @CsvSource(
      delimiter = ';',
      value = {
        "stone; 1; stone",
        "chest[facing=south]; 1; chest[facing=west]",
        "chest[facing=east]; 3; chest[facing=north]",
        "barrel[facing=up]; 1; barrel[facing=up]",
        "oak_log[axis=x]; 1; oak_log[axis=z]",
        "oak_log[axis=x]; 2; oak_log[axis=x]",
        "oak_fence[east=true,north=false]; 1; oak_fence[east=false,south=true]",
        "rail[shape=ascending_south]; 1; rail[shape=ascending_west]",
        "rail[shape=south_east]; 2; rail[shape=north_west]",
        "oak_stairs[facing=north,shape=straight]; 2; oak_stairs[facing=south,shape=straight]",
        "oak_sign[rotation=14]; 1; oak_sign[rotation=2]"
      })
  void turnsEveryDirectionalProperty(String state, int turn, String expected) {
    assertThat(Turn.state(state, turn)).isEqualTo(expected);
  }

  @Test
  void fourQuartersComeBackRound() {
    for (var turn = 0; turn < 4; turn++) {
      var x = Turn.x(3, 7, turn);
      var z = Turn.z(3, 7, turn);
      var back = (4 - turn) % 4;
      assertThat(Turn.x(x, z, back)).isEqualTo(3);
      assertThat(Turn.z(x, z, back)).isEqualTo(7);
    }
  }
}
