package com.shepherdjerred.thestorm.world.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.util.Map;
import org.junit.jupiter.api.Test;

final class RecentWorldsTest {

  private static final RecentWorlds NONE = new RecentWorlds(Map.of());

  @Test
  void aNewPlayerHasNoWorld() {
    assertThat(NONE.most()).isEmpty();
  }

  @Test
  void theWorldWithTheMostTimeWinsOverABriefLaterVisit() {
    var recent = NONE.spent("frontier", Duration.ofHours(3)).spent("world", Duration.ofMinutes(20));
    assertThat(recent.most()).contains("frontier");
  }

  @Test
  void movingWorldsTakesOverAsOldTimeFades() {
    var moved = NONE;
    for (var hour = 0; hour < 100; hour++) moved = moved.spent("world", Duration.ofHours(1));
    for (var hour = 0; hour < 11; hour++) moved = moved.spent("frontier", Duration.ofHours(1));
    assertThat(moved.most()).contains("frontier");
  }

  @Test
  void anHourCountsHalfAfterTheHalfLife() {
    var recent = NONE.spent("frontier", Duration.ofHours(1)).spent("world", RecentWorlds.HALF_LIFE);
    assertThat(recent.seconds().get("frontier")).isEqualTo(1800.0);
  }
}
