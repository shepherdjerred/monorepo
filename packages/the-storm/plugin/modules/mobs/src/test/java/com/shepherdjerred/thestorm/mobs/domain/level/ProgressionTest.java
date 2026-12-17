package com.shepherdjerred.thestorm.mobs.domain.level;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;

import java.time.Duration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

final class ProgressionTest {

  /** The shipped curve: full difficulty after 150 active hours, squared, Hard damage at the top. */
  static final Progression SHIPPED = new Progression(Duration.ofHours(150), 2.0, 1.5);

  static long hours(double hours) {
    return Math.round(hours * Duration.ofHours(1).toMillis());
  }

  @ParameterizedTest
  @CsvSource({
    // active hours, progress, level ceiling (cap 100), mob damage to the player
    "0, 0, 1, 1",
    "12, 0.0064, 1, 1.0032",
    "75, 0.25, 25, 1.125",
    "150, 1, 100, 1.5",
    "300, 1, 100, 1.5",
  })
  void theShippedCurveEasesInToFullDifficultyAt150Hours(
      double activeHours, double progress, int ceiling, double damage) {
    var millis = hours(activeHours);
    assertThat(SHIPPED.progress(millis)).isCloseTo(progress, within(1e-12));
    assertThat(SHIPPED.levelCeiling(millis, 100)).isEqualTo(ceiling);
    assertThat(SHIPPED.playerDamageFactor(millis)).isCloseTo(damage, within(1e-12));
  }

  @Test
  void damageStartsAtExactlyNormalAndEndsAtExactlyTheConfiguredFactor() {
    assertThat(SHIPPED.playerDamageFactor(0)).isEqualTo(1.0);
    assertThat(SHIPPED.playerDamageFactor(hours(150))).isEqualTo(1.5);
    assertThat(SHIPPED.playerDamageFactor(Long.MAX_VALUE)).isEqualTo(1.5);
    var flat = new Progression(Duration.ofHours(150), 2.0, 1.0);
    assertThat(flat.playerDamageFactor(hours(150))).isEqualTo(1.0);
  }

  @Test
  void theLastMillisecondBeforeFullDifficultyIsOneLevelShort() {
    var almost = Duration.ofHours(150).toMillis() - 1;
    assertThat(SHIPPED.levelCeiling(almost, 100)).isEqualTo(99);
  }

  @Test
  void anExponentOfOneIsLinear() {
    var linear = new Progression(Duration.ofHours(100), 1.0, 1.5);
    assertThat(linear.levelCeiling(hours(12), 100)).isEqualTo(12);
    assertThat(linear.levelCeiling(hours(75), 100)).isEqualTo(75);
    assertThat(linear.playerDamageFactor(hours(50))).isCloseTo(1.25, within(1e-12));
  }

  @Test
  void nonsenseIsRejected() {
    assertThatThrownBy(() -> new Progression(Duration.ZERO, 2.0, 1.5))
        .hasMessageContaining("fullDifficultyAfter");
    assertThatThrownBy(() -> new Progression(Duration.ofHours(-1), 2.0, 1.5))
        .hasMessageContaining("fullDifficultyAfter");
    assertThatThrownBy(() -> new Progression(Duration.ofHours(150), 0.5, 1.5))
        .hasMessageContaining("easeExponent");
    assertThatThrownBy(() -> new Progression(Duration.ofHours(150), Double.NaN, 1.5))
        .hasMessageContaining("easeExponent");
    assertThatThrownBy(() -> new Progression(Duration.ofHours(150), 2.0, 0.9))
        .hasMessageContaining("playerDamageAtFull");
    assertThatThrownBy(() -> new Progression(Duration.ofHours(150), 2.0, 3.5))
        .hasMessageContaining("playerDamageAtFull");
    assertThatThrownBy(() -> SHIPPED.progress(-1)).hasMessageContaining("activeMillis");
    assertThatThrownBy(() -> SHIPPED.levelCeiling(0, 0)).hasMessageContaining("cap");
  }
}
