package com.shepherdjerred.thestorm.world.domain;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

/** A quarter of counted players, which is what world.yml sets. */
final class SleepFractionTest {

  @Test
  void oneOfFourSkipsAndOneOfFiveDoesNot() {
    assertThat(SleepFraction.skips(1, 1, 25)).isTrue();
    assertThat(SleepFraction.skips(1, 4, 25)).isTrue();
    assertThat(SleepFraction.skips(1, 5, 25)).isFalse();
    assertThat(SleepFraction.skips(2, 5, 25)).isTrue();
  }
}
