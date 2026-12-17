package com.shepherdjerred.thestorm.towns.domain.protection;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import org.junit.jupiter.api.Test;

final class RefusalWindowTest {

  @Test
  void aSpotCountsOncePerWindow() {
    var window = new RefusalWindow(1_000);

    assertThat(window.counts("hopper", 0)).isTrue();
    assertThat(window.counts("hopper", 999)).isFalse();
    assertThat(window.counts("hopper", 1_000)).isTrue();
  }

  @Test
  void aDifferentSpotCountsAtOnce() {
    var window = new RefusalWindow(1_000);

    assertThat(window.counts("hopper", 0)).isTrue();
    assertThat(window.counts("chest", 1)).isTrue();
  }

  @Test
  void thousandsOfLiveSpotsStayBounded() {
    var window = new RefusalWindow(60_000);
    for (var spot = 0; spot < 5_000; spot++) {
      assertThat(window.counts(spot, 0)).isTrue();
    }

    assertThat(window.counts(4_999, 1)).isFalse();
  }

  @Test
  void aNegativeWindowIsRefused() {
    assertThatThrownBy(() -> new RefusalWindow(-1)).isInstanceOf(IllegalArgumentException.class);
  }
}
