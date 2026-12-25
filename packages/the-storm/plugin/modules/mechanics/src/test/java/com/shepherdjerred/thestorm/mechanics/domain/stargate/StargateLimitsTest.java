package com.shepherdjerred.thestorm.mechanics.domain.stargate;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

final class StargateLimitsTest {
  private final StargateLimits limits = new StargateLimits(List.of(0, 1, 2, 4, 6));

  @Test
  void eachMechanicLevelHasItsOwnLimit() {
    assertThat(IntStream.rangeClosed(0, 5).map(limits::at)).containsExactly(0, 0, 1, 2, 4, 6);
    assertThat(limits.buildLevel()).isEqualTo(2);
  }

  @Test
  void nextNamesTheFirstLevelThatRaisesTheLimit() {
    assertThat(limits.next(0)).contains(new StargateLimits.Raise(2, 1));
    assertThat(limits.next(2)).contains(new StargateLimits.Raise(3, 2));
    assertThat(limits.next(4)).contains(new StargateLimits.Raise(5, 6));
    assertThat(limits.next(5)).isEmpty();
    var flat = new StargateLimits(List.of(1, 1, 1, 3, 3));
    assertThat(flat.next(1)).contains(new StargateLimits.Raise(4, 3));
    assertThat(flat.next(4)).isEmpty();
  }

  @Test
  void rejectsMissingFallingNegativeAndAllZeroLimits() {
    for (var invalid :
        List.of(
            List.of(0, 1, 2, 4),
            List.of(0, 2, 1, 4, 6),
            List.of(-1, 1, 2, 4, 6),
            List.of(0, 0, 0, 0, 0))) {
      assertThatThrownBy(() -> new StargateLimits(invalid))
          .isInstanceOf(IllegalArgumentException.class);
    }
  }
}
