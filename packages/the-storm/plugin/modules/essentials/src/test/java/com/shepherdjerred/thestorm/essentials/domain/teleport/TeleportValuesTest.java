package com.shepherdjerred.thestorm.essentials.domain.teleport;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.essentials.domain.place.Position;
import java.time.Duration;
import java.time.LocalDate;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;

final class TeleportValuesTest {
  @Test
  void kindsRoundTripAndUnknownKindsFail() {
    for (var kind : TeleportKind.values()) {
      assertThat(TeleportKind.fromId(kind.id())).isEqualTo(kind);
    }
    assertThatThrownBy(() -> TeleportKind.fromId("unknown"))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void pricesMustBeValid() {
    assertThatThrownBy(() -> new TeleportPrice(-1, Duration.ZERO))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new TeleportPrice(1, Duration.ofSeconds(-1)))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void theFreePeriodAndDailyFreeSpawnMustBeValid() {
    var pricing = TeleportPricerTest.pricing();
    assertThatThrownBy(() ->
            new TeleportPricing(
                pricing.prices(), Duration.ofSeconds(-1), pricing.freeSpawn(), pricing.ramp()))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(
            new TeleportPricing(
                    pricing.prices(), Duration.ZERO, pricing.freeSpawn(), pricing.ramp())
                .rtpFreeFor())
        .isZero();
    assertThatThrownBy(() -> new DailyFreeSpawn(-1, "America/Los_Angeles"))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new DailyFreeSpawn(1, "Not/A_Zone"))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(new DailyFreeSpawn(0, "America/Los_Angeles").perDay()).isZero();
  }

  @Test
  void quotesCooldownRefusalsAndUsageCannotBeInvalid() {
    assertThatThrownBy(() -> new Quote(TeleportKind.HOME, -1, Duration.ZERO))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Quote(TeleportKind.HOME, 0, Duration.ofSeconds(-1)))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Quote(TeleportKind.HOME, 0, Duration.ZERO, true))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Quote(TeleportKind.SPAWN, 10, Duration.ZERO, true))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new OnCooldown(TeleportKind.HOME, Duration.ZERO))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(
            () -> new TeleportUsage(Map.of(), List.of(), Map.of(LocalDate.of(2026, 9, 25), -1)))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void warmupIgnoresLookingAroundAndMovingWithinTheBlock() {
    var start = new Position("world", 10.2, 64, -3.9, 0, 0);
    assertThat(Warmup.interruptedBy(start, new Position("world", 10.9, 64.5, -3.1, 90, 45)))
        .isFalse();
  }

  @Test
  void warmupCancelsOnAnotherBlockOrWorld() {
    var start = new Position("world", 10.2, 64, -3.9, 0, 0);
    assertThat(Warmup.interruptedBy(start, new Position("world", 11.0, 64, -3.9, 0, 0))).isTrue();
    assertThat(Warmup.interruptedBy(start, new Position("world", 10.2, 65, -3.9, 0, 0))).isTrue();
    assertThat(Warmup.interruptedBy(start, new Position("world", 10.2, 64, -4.01, 0, 0))).isTrue();
    assertThat(Warmup.interruptedBy(start, new Position("world", 10.2, 64, -3.0, 0, 0))).isTrue();
    assertThat(Warmup.interruptedBy(start, new Position("world", 10.2, 64, -4.0, 0, 0))).isFalse();
    assertThat(Warmup.interruptedBy(start, new Position("world_nether", 10.2, 64, -3.9, 0, 0)))
        .isTrue();
  }
}
