package com.shepherdjerred.thestorm.mobs.domain.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;

import com.shepherdjerred.thestorm.mobs.domain.config.BeginnerLuck.Milestone;
import java.time.Duration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

final class BeginnerLuckTest {
  private static final long HOUR = 3_600_000;
  private final BeginnerLuck luck =
      new BeginnerLuck(Duration.ofHours(6), Duration.ofHours(12), 0.1, 1, 64, 3, 8);

  static BeginnerLuck window(Duration calmFor, Duration normalAfter) {
    return new BeginnerLuck(calmFor, normalAfter, 0.1, 1, 64, 3, 8);
  }

  @ParameterizedTest
  @CsvSource({
    "0, 0, 3",
    "3, 0, 3",
    "6, 0, 3",
    "7.5, 0.15625, 4",
    "9, 0.5, 6",
    "10.5, 0.84375, 7",
    "12, 1, 8",
    "24, 1, 8"
  })
  void theRampEasesInAndOutAlongASmoothstep(double hours, double progress, int cap) {
    var ticks = (long) (hours * HOUR);
    assertThat(luck.progress(ticks)).isCloseTo(progress, within(0.000001));
    assertThat(luck.maxAggro(ticks)).isEqualTo(cap);
  }

  @ParameterizedTest
  @CsvSource({
    "0, 0.1, 1",
    "3, 0.1, 1",
    "6, 0.1, 1",
    "7.5, 0.240625, 8",
    "9, 0.55, 25",
    "10.5, 0.859375, 42",
    "12, 1, 50",
    "24, 1, 50"
  })
  void damageAndLevelFollowTheEasedRamp(double hours, double multiplier, int level) {
    var ticks = (long) (hours * HOUR);
    assertThat(luck.damageMultiplier(ticks)).isCloseTo(multiplier, within(0.000001));
    assertThat(luck.effectiveLevel(50, ticks)).isEqualTo(level);
  }

  @Test
  void progressionIsMonotonicIncludingExactBoundaries() {
    var previous = 0.0;
    var previousCap = 3;
    for (long ticks = 0; ticks <= 12 * HOUR; ticks += 1000) {
      var progress = luck.progress(ticks);
      assertThat(progress).isBetween(previous, 1.0);
      assertThat(luck.maxAggro(ticks)).isBetween(previousCap, 8);
      previous = progress;
      previousCap = luck.maxAggro(ticks);
    }
    assertThat(luck.progress(6 * HOUR)).isZero();
    assertThat(luck.progress(12 * HOUR - 1)).isLessThan(1);
    assertThat(luck.progress(12 * HOUR)).isOne();
  }

  @Test
  void theCurveHasNoJumpOrKinkAtEitherEndOfTheRamp() {
    for (var boundary : new long[] {6 * HOUR, 12 * HOUR}) {
      var before = luck.progress(boundary - 1);
      var at = luck.progress(boundary);
      var after = luck.progress(boundary + 1);
      // A linear ramp moves about 4.6e-8 per millisecond; the eased ends move far less.
      assertThat(at - before).isBetween(0.0, 1e-12);
      assertThat(after - at).isBetween(0.0, 1e-12);
      assertThat(luck.damageMultiplier(boundary + 1) - luck.damageMultiplier(boundary - 1))
          .isBetween(0.0, 1e-12);
    }
  }

  @Test
  void aCapWithNoGrowthStaysFlatThroughTheRamp() {
    var flat = new BeginnerLuck(Duration.ofHours(6), Duration.ofHours(12), 0.1, 1, 64, 5, 5);
    assertThat(flat.maxAggro(0)).isEqualTo(5);
    assertThat(flat.maxAggro(9 * HOUR)).isEqualTo(5);
    assertThat(flat.maxAggro(12 * HOUR)).isEqualTo(5);
  }

  @Test
  void milestonesFollowTheConfiguredWindow() {
    assertThat(luck.milestone(0)).isEqualTo(Milestone.CALM);
    assertThat(luck.milestone(6 * HOUR - 1)).isEqualTo(Milestone.CALM);
    assertThat(luck.milestone(6 * HOUR)).isEqualTo(Milestone.EASING);
    assertThat(luck.milestone(10 * HOUR - 1)).isEqualTo(Milestone.EASING);
    assertThat(luck.milestone(10 * HOUR)).isEqualTo(Milestone.TWO_HOURS_LEFT);
    assertThat(luck.milestone(11 * HOUR + 30 * 60_000 - 1)).isEqualTo(Milestone.TWO_HOURS_LEFT);
    assertThat(luck.milestone(11 * HOUR + 30 * 60_000)).isEqualTo(Milestone.HALF_HOUR_LEFT);
    assertThat(luck.milestone(12 * HOUR - 1)).isEqualTo(Milestone.HALF_HOUR_LEFT);
    assertThat(luck.milestone(12 * HOUR)).isEqualTo(Milestone.ENDED);
  }

  @Test
  void aHeadsUpInsideTheCalmPeriodIsSkipped() {
    var shortRamp = window(Duration.ofHours(1), Duration.ofMinutes(150));
    assertThat(shortRamp.milestone(30 * 60_000)).isEqualTo(Milestone.CALM);
    assertThat(shortRamp.milestone(HOUR)).isEqualTo(Milestone.EASING);
    assertThat(shortRamp.milestone(2 * HOUR - 1)).isEqualTo(Milestone.EASING);
    assertThat(shortRamp.milestone(2 * HOUR)).isEqualTo(Milestone.HALF_HOUR_LEFT);

    var tiny = window(Duration.ofMinutes(20), Duration.ofMinutes(40));
    assertThat(tiny.milestone(0)).isEqualTo(Milestone.CALM);
    assertThat(tiny.milestone(30 * 60_000)).isEqualTo(Milestone.EASING);
    assertThat(tiny.milestone(40 * 60_000)).isEqualTo(Milestone.ENDED);
  }

  @Test
  void shortConfiguredWindowsKeepMillisecondPrecision() {
    var shortWindow = window(Duration.ofMillis(100), Duration.ofMillis(500));
    assertThat(shortWindow.progress(300)).isEqualTo(0.5);
    assertThatThrownBy(() -> window(Duration.ZERO, Duration.ofNanos(1)))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @Test
  void invalidConfigurationAndCorruptPlaytimeAreRejected() {
    assertThatThrownBy(() -> window(Duration.ofHours(-1), Duration.ofHours(12)))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> window(Duration.ofHours(6), Duration.ofHours(6)))
        .isInstanceOf(IllegalArgumentException.class);
    for (var multiplier : new double[] {-0.1, 1.1, Double.NaN, Double.POSITIVE_INFINITY}) {
      assertThatThrownBy(() ->
              new BeginnerLuck(Duration.ofHours(6), Duration.ofHours(12), multiplier, 1, 64, 3, 8))
          .isInstanceOf(IllegalArgumentException.class);
    }
    assertThatThrownBy(() -> luck.progress(-1)).isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> luck.milestone(-1)).isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> luck.effectiveLevel(0, 0))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @ParameterizedTest
  @CsvSource({"3, 2", "3, 17", "8, 7", "0, 8", "9, 9"})
  void theMobCapMustStartSensiblyAndOnlyGrow(int maxAggro, int finalMaxAggro) {
    assertThatThrownBy(() ->
            new BeginnerLuck(
                Duration.ofHours(6), Duration.ofHours(12), 0.1, 1, 64, maxAggro, finalMaxAggro))
        .isInstanceOf(IllegalArgumentException.class);
  }

  @ParameterizedTest
  @CsvSource({"3, 3", "3, 16", "8, 16", "1, 1"})
  void aCapThatHoldsOrGrowsWithinBoundsIsAccepted(int maxAggro, int finalMaxAggro) {
    var accepted =
        new BeginnerLuck(
            Duration.ofHours(6), Duration.ofHours(12), 0.1, 1, 64, maxAggro, finalMaxAggro);
    assertThat(accepted.maxAggro(0)).isEqualTo(maxAggro);
    assertThat(accepted.maxAggro(12 * 3_600_000)).isEqualTo(finalMaxAggro);
  }
}
