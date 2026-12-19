package com.shepherdjerred.thestorm.stats.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.config.StrictYaml;
import com.shepherdjerred.thestorm.core.result.Result;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;

final class KickExemptionConfigTest {

  private static final Path SHIPPED = Path.of("../../../server/owned/plugins/TheStorm/kicks.yml");
  private static final List<String> CHECKS = List.of("Simulation", "GroundSpoof", "Timer");

  private static KickExemptionConfig.TrustedFloating trusted(
      List<KickExemptionConfig.Tier> tiers, int maxPerHour) {
    return new KickExemptionConfig.TrustedFloating(tiers, maxPerHour, 5_000L, 60, CHECKS);
  }

  private static KickExemptionConfig.Tier tier(int afterHours, int perHour) {
    return new KickExemptionConfig.Tier(afterHours, perHour);
  }

  @Test
  void tierRatesFollowPlaytime() {
    var limits = KickExemptionsTest.TRUSTED;
    assertThat(limits.perHour(Duration.ZERO)).isZero();
    assertThat(limits.perHour(Duration.ofHours(2).minusSeconds(1))).isZero();
    assertThat(limits.perHour(Duration.ofHours(2))).isEqualTo(1);
    assertThat(limits.perHour(Duration.ofHours(10))).isEqualTo(2);
    assertThat(limits.perHour(Duration.ofHours(19))).isEqualTo(2);
    assertThat(limits.perHour(Duration.ofHours(20))).isEqualTo(3);
    assertThat(limits.perHour(Duration.ofDays(400))).isEqualTo(3);
  }

  @Test
  void movementChecksMatchLikeGrimPunishmentGroups() {
    var limits = KickExemptionsTest.TRUSTED;
    assertThat(limits.isMovementCheck("Simulation")).isTrue();
    assertThat(limits.isMovementCheck("NoFallA")).isTrue();
    assertThat(limits.isMovementCheck("timer")).isTrue();
    assertThat(limits.isMovementCheck("Reach")).isFalse();
    assertThat(limits.isMovementCheck("BadPacketsX")).isFalse();
  }

  @Test
  void theShippedKicksYmlParsesStrictly() throws Exception {
    var parsed =
        StrictYaml.parse("kicks.yml", Files.readString(SHIPPED), KickExemptionConfig.class);
    assertThat(parsed).as(String.valueOf(parsed)).isInstanceOf(Result.Ok.class);
    var config = ((Result.Ok<KickExemptionConfig, ?>) parsed).value();
    assertThat(config.trustedFloating().maxPerHour()).isEqualTo(3);
    assertThat(config.trustedFloating().perHour(Duration.ofHours(20))).isEqualTo(3);
    assertThat(config.trustedFloating().movementFindingCooldown()).isEqualTo(Duration.ofHours(1));
  }

  @Test
  void badTrustedFloatingConfigsAreRejected() {
    var valid = List.of(tier(2, 1), tier(10, 2), tier(20, 3));
    assertThatThrownBy(() -> trusted(valid, 4)).hasMessageContaining("maxPerHour must be 1..3");
    assertThatThrownBy(() -> trusted(valid, 0)).hasMessageContaining("maxPerHour");
    assertThatThrownBy(() -> trusted(valid, 2)).hasMessageContaining("exceeds maxPerHour");
    assertThatThrownBy(() -> trusted(List.of(), 3)).hasMessageContaining("must not be empty");
    assertThatThrownBy(() -> trusted(List.of(tier(10, 1), tier(2, 2)), 3))
        .hasMessageContaining("must ascend");
    assertThatThrownBy(() -> trusted(List.of(tier(2, 2), tier(10, 1)), 3))
        .hasMessageContaining("must ascend");
    assertThatThrownBy(() -> tier(-1, 1)).hasMessageContaining("afterHours");
    assertThatThrownBy(() -> tier(2, 0)).hasMessageContaining("perHour");
    assertThatThrownBy(() -> new KickExemptionConfig.TrustedFloating(valid, 3, 0L, 60, CHECKS))
        .hasMessageContaining("incidentMillis");
    assertThatThrownBy(() -> new KickExemptionConfig.TrustedFloating(valid, 3, 5_000L, 0, CHECKS))
        .hasMessageContaining("movementFindingCooldownMinutes");
    assertThatThrownBy(
            () -> new KickExemptionConfig.TrustedFloating(valid, 3, 5_000L, 60, List.of()))
        .hasMessageContaining("movementChecks");
    assertThatThrownBy(
            () -> new KickExemptionConfig.TrustedFloating(valid, 3, 5_000L, 60, List.of(" ")))
        .hasMessageContaining("movementChecks");
  }
}
