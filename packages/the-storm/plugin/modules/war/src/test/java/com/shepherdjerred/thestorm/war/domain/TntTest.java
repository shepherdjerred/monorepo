package com.shepherdjerred.thestorm.war.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.OptionalInt;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

final class TntTest {

  @Test
  void costRisesWithTheSquareOfPotency() {
    var tnt = new Tnt(5, false);
    assertThat(IntStream.of(1, 3, 5, 10).map(tnt::cost)).containsExactly(5, 45, 125, 500);
  }

  @Test
  void theWholeCostIsTakenOrNothingIs() {
    var tnt = new Tnt(5, false);
    assertThat(tnt.take(45, 3)).isEqualTo(OptionalInt.of(45));
    assertThat(tnt.take(44, 3)).isEmpty();
  }

  @Test
  void freeTntIsNeitherNeededNorTaken() {
    assertThat(new Tnt(5, true).take(0, 10)).isEqualTo(OptionalInt.of(0));
  }
}
