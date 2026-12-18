package com.shepherdjerred.thestorm.stats.domain;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;

import java.time.Duration;
import java.time.Instant;
import org.junit.jupiter.api.Test;

final class FloatingAllowanceTest {

  private static final Instant START = Instant.parse("2026-12-18T20:53:00Z");

  @Test
  void aNewBucketIsFullAtItsRate() {
    var bucket = FloatingAllowance.full(3, START);
    assertThat(bucket.tokens()).isEqualTo(3.0);
    assertThat(bucket.capacity()).isEqualTo(3);
    assertThat(bucket.isFullAt(START)).isTrue();
  }

  @Test
  void spendingTakesOneWholeTokenAndAnEmptyBucketRefusesToSpend() {
    var bucket = FloatingAllowance.full(1, START).spend();
    assertThat(bucket.tokens()).isZero();
    assertThat(bucket.canSpend()).isFalse();
    assertThatThrownBy(bucket::spend).isInstanceOf(IllegalStateException.class);
  }

  @Test
  void tokensRefillContinuouslyAtTheRateUpToTheCapacity() {
    var empty = FloatingAllowance.full(2, START).spend().spend();
    assertThat(empty.at(2, START.plus(Duration.ofMinutes(15))).tokens())
        .isCloseTo(0.5, within(1e-9));
    assertThat(empty.at(2, START.plus(Duration.ofMinutes(30))).canSpend()).isTrue();
    assertThat(empty.at(2, START.plus(Duration.ofHours(5))).tokens()).isEqualTo(2.0);
    assertThat(empty.isFullAt(START.plus(Duration.ofMinutes(59)))).isFalse();
    assertThat(empty.isFullAt(START.plus(Duration.ofHours(1)))).isTrue();
  }

  @Test
  void aHigherTierRaisesTheCapacityAndALowerOneClampsTheTokens() {
    var full = FloatingAllowance.full(1, START);
    var promoted = full.at(3, START.plus(Duration.ofMinutes(20)));
    assertThat(promoted.capacity()).isEqualTo(3);
    assertThat(promoted.tokens()).isCloseTo(2.0, within(1e-9));
    assertThat(FloatingAllowance.full(3, START).at(1, START).tokens()).isEqualTo(1.0);
  }

  @Test
  void anEmptiedBucketStaysEmptyUntilItsCooldownEnds() {
    var cooldownEnd = START.plus(Duration.ofHours(1));
    var emptied = FloatingAllowance.full(3, START).emptyUntil(cooldownEnd);
    assertThat(emptied.at(3, START.plus(Duration.ofMinutes(59))).tokens()).isZero();
    assertThat(emptied.isFullAt(START.plus(Duration.ofMinutes(59)))).isFalse();
    assertThat(emptied.at(3, cooldownEnd.plus(Duration.ofMinutes(20))).tokens())
        .isCloseTo(1.0, within(1e-9));
  }

  @Test
  void tokensCannotLeaveTheirBounds() {
    assertThatThrownBy(() -> new FloatingAllowance(-0.1, 1, START))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new FloatingAllowance(2.0, 1, START))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new FloatingAllowance(0.0, -1, START))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
