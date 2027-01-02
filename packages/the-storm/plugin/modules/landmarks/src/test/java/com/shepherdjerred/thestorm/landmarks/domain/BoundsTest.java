package com.shepherdjerred.thestorm.landmarks.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import org.junit.jupiter.api.Test;

class BoundsTest {
  /** A building of 10 blocks a side with a porch on its east side. */
  private final Bounds bounds =
      new Bounds(
          List.of(
              new Bounds.Box(new Spot(0, 50, 0), new Spot(10, 60, 10)),
              new Bounds.Box(new Spot(10, 50, 4), new Spot(12, 54, 6))));

  @Test
  void holdsEveryPartOfTheBuilding() {
    assertThat(bounds.holds(new Spot(0, 50, 0))).isTrue();
    assertThat(bounds.holds(new Spot(9.9, 59.9, 9.9))).isTrue();
    assertThat(bounds.holds(new Spot(11, 51, 5))).isTrue();
  }

  @Test
  void letsNothingPastTheDoor() {
    assertThat(bounds.holds(new Spot(12, 51, 5))).isFalse();
    assertThat(bounds.holds(new Spot(10.1, 51, 7))).isFalse();
    assertThat(bounds.holds(new Spot(5, 60, 5))).isFalse();
    assertThat(bounds.holds(new Spot(-0.1, 55, 5))).isFalse();
  }
}
