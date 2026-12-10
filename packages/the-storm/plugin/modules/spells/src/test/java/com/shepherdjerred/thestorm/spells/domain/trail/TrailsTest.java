package com.shepherdjerred.thestorm.spells.domain.trail;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.spells.domain.geometry.Vec3;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class TrailsTest {

  private static final Instant NOW = Instant.parse("2026-12-10T12:00:00Z");
  private static final UUID PLAYER = UUID.fromString("00000000-0000-4000-8000-000000000001");
  private static final String OVERWORLD = "minecraft:overworld";

  private static Trails.Sample at(int second, String world, double x) {
    return new Trails.Sample(NOW.plusSeconds(second), world, new Vec3(x, 64, 0), 0, 0);
  }

  @Test
  void returnsTheNewestSampleTakenAtOrBeforeTheMoment() {
    var trails = new Trails(8);
    for (var second = 0; second < 6; second++) {
      trails.record(PLAYER, at(second, OVERWORLD, second));
    }

    assertThat(trails.at(PLAYER, NOW.plusSeconds(3))).map(s -> s.position().x()).contains(3.0);
    assertThat(trails.at(PLAYER, NOW.plusMillis(2_500))).map(s -> s.position().x()).contains(2.0);
    assertThat(trails.at(PLAYER, NOW.minusSeconds(1))).isEmpty();
  }

  @Test
  void aFullTrailForgetsItsOldestSample() {
    var trails = new Trails(3);
    for (var second = 0; second < 5; second++) {
      trails.record(PLAYER, at(second, OVERWORLD, second));
    }

    assertThat(trails.size(PLAYER)).isEqualTo(3);
    assertThat(trails.at(PLAYER, NOW.plusSeconds(1))).isEmpty();
    assertThat(trails.at(PLAYER, NOW.plusSeconds(2))).map(s -> s.position().x()).contains(2.0);
  }

  @Test
  void anotherWorldStartsTheTrailAfresh() {
    var trails = new Trails(8);
    trails.record(PLAYER, at(0, OVERWORLD, 0));
    trails.record(PLAYER, at(1, "minecraft:the_nether", 1));

    assertThat(trails.size(PLAYER)).isEqualTo(1);
    assertThat(trails.at(PLAYER, NOW)).isEmpty();
  }

  @Test
  void anOutOfOrderSampleIsIgnoredAndClearingForgetsTheTrail() {
    var trails = new Trails(8);
    trails.record(PLAYER, at(5, OVERWORLD, 5));
    trails.record(PLAYER, at(1, OVERWORLD, 1));

    assertThat(trails.size(PLAYER)).isEqualTo(1);
    trails.clear(PLAYER);
    assertThat(trails.at(PLAYER, NOW.plusSeconds(10))).isEmpty();
  }

  @Test
  void aTrailNeedsRoom() {
    assertThatThrownBy(() -> new Trails(0)).isInstanceOf(IllegalArgumentException.class);
  }
}
