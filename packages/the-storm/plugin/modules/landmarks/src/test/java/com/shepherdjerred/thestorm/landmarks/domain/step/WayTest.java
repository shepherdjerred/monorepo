package com.shepherdjerred.thestorm.landmarks.domain.step;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.landmarks.domain.Spot;
import java.time.Duration;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class WayTest {
  private static final UUID ANN = new UUID(0, 1);
  private static final UUID BEN = new UUID(0, 2);
  private final Way way = new Way(new Spot(0, 100, 0), new Spot(80, 120, 0), 8);

  @Test
  void onlySomebodyWhoWalkedEveryStretchHasWalkedTheWay() {
    for (var x = 5; x < 80; x += 10) {
      assertThat(way.whole(ANN)).isFalse();
      way.step(ANN, new Spot(x, 90, 3));
    }
    assertThat(way.whole(ANN)).isTrue();
    // Whoever flies from one end to the other has walked only the ends.
    way.step(BEN, new Spot(0, 100, 0));
    way.step(BEN, new Spot(80, 120, 0));
    assertThat(way.walked(BEN)).isEqualTo(2);
    assertThat(way.whole(BEN)).isFalse();
  }

  @Test
  void placesBeyondTheEndsBelongToTheFirstAndTheLastStretch() {
    assertThat(way.stretch(new Spot(-9, 100, 0))).isZero();
    assertThat(way.stretch(new Spot(95, 100, 0))).isEqualTo(7);
  }

  @Test
  void theWindBlowsStraightAcross() {
    assertThat(way.across(true)).isEqualTo(new Spot(0, 0, -1));
    assertThat(way.across(false)).isEqualTo(new Spot(-0.0, 0, 1));
  }

  @Test
  void aGustEndsBeforeTheNextIsAnnounced() {
    var second = Duration.ofSeconds(1);
    assertThatThrownBy(() -> new Crossing.Gusts(second.multipliedBy(2), second, second, 0.3))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
