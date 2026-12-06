package com.shepherdjerred.thestorm.skills.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;

import org.junit.jupiter.api.Test;

final class ExperienceTest {

  @Test
  void curveIsStrictlyIncreasingToOneThousand() {
    assertThat(Experience.required(0)).isZero();
    assertThat(Experience.required(Experience.MAX_LEVEL)).isEqualTo(2_014_800L);
    for (int level = 1; level <= Experience.MAX_LEVEL; level++) {
      long threshold = Experience.required(level);
      assertThat(threshold).isGreaterThan(Experience.required(level - 1));
      assertThat(Experience.level(threshold)).isEqualTo(level);
      assertThat(Experience.level(threshold - 1)).isEqualTo(level - 1);
    }
  }

  @Test
  void curveHitsExpectedMilestoneCheckpoints() {
    assertThat(Experience.level(5_000L)).isEqualTo(97);
    assertThat(Experience.level(50_000L)).isEqualTo(262);
    assertThat(Experience.level(2_014_800L)).isEqualTo(1000);
  }

  @Test
  void progressHelpersReportLevelSpanAndFraction() {
    long lv10 = Experience.required(10);
    long lv11 = Experience.required(11);
    long span = lv11 - lv10;
    long halfSpan = span / 2;
    long halfway = lv10 + halfSpan;

    assertThat(Experience.xpIntoLevel(0L)).isZero();
    assertThat(Experience.xpForNextLevel(0L)).isEqualTo(Experience.required(1));
    assertThat(Experience.progressFraction(0L)).isZero();

    assertThat(Experience.xpIntoLevel(lv10)).isZero();
    assertThat(Experience.xpForNextLevel(lv10)).isEqualTo(span);
    assertThat(Experience.progressFraction(lv10)).isZero();

    assertThat(Experience.xpIntoLevel(halfway)).isEqualTo(halfSpan);
    assertThat(Experience.xpForNextLevel(halfway)).isEqualTo(span);
    assertThat(Experience.progressFraction(halfway))
        .isCloseTo((double) halfSpan / (double) span, within(1e-9));

    long cap = Experience.required(Experience.MAX_LEVEL);
    assertThat(Experience.xpIntoLevel(cap)).isZero();
    assertThat(Experience.xpForNextLevel(cap)).isZero();
    assertThat(Experience.progressFraction(cap)).isEqualTo(1.0);
    assertThat(Experience.progressFraction(Long.MAX_VALUE)).isEqualTo(1.0);
  }

  @Test
  void awardsCapAtTheFinalThreshold() {
    long cap = Experience.required(Experience.MAX_LEVEL);
    assertThat(Experience.award(cap - 1, 100)).isEqualTo(cap);
    assertThat(Experience.award(cap, 1)).isEqualTo(cap);
    assertThat(Experience.level(Long.MAX_VALUE)).isEqualTo(Experience.MAX_LEVEL);
  }

  @Test
  void invalidValuesFail() {
    assertThatThrownBy(() -> Experience.required(-1)).isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> Experience.required(1001))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> Experience.level(-1)).isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> Experience.xpIntoLevel(-1))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> Experience.xpForNextLevel(-1))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> Experience.progressFraction(-1))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> Experience.award(0, 0)).isInstanceOf(IllegalArgumentException.class);
  }
}
