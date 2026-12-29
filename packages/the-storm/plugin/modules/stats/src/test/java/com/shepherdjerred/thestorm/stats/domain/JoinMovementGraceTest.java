package com.shepherdjerred.thestorm.stats.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.Test;

final class JoinMovementGraceTest {
  private static final UUID PLAYER = UUID.fromString("9539add5-4359-4611-9984-2d23336359a3");
  private static final Instant JOINED = Instant.parse("2026-12-29T09:00:00Z");

  @Test
  void forgivesOnlyOneRecoveryInTheFirstFiveSeconds() {
    var grace = new JoinMovementGrace(() -> true);
    grace.begin(PLAYER, JOINED);

    assertThat(grace.tryRecover(PLAYER, JOINED.plusMillis(4_999L)))
        .contains(Duration.ofMillis(4_999L));
    assertThat(grace.tryRecover(PLAYER, JOINED.plusMillis(4_999L))).isEmpty();

    grace.begin(PLAYER, JOINED);
    assertThat(grace.tryRecover(PLAYER, JOINED.minusMillis(1L))).isEmpty();
    assertThat(grace.tryRecover(PLAYER, JOINED.plusSeconds(5))).isEmpty();
  }

  @Test
  void leavingClosesTheWindowAndRejoiningStartsANewOne() {
    var grace = new JoinMovementGrace(() -> true);
    grace.begin(PLAYER, JOINED);
    grace.forget(PLAYER);
    assertThat(grace.tryRecover(PLAYER, JOINED.plusSeconds(1))).isEmpty();

    var rejoined = JOINED.plusSeconds(2);
    grace.begin(PLAYER, rejoined);
    assertThat(grace.tryRecover(PLAYER, rejoined)).contains(Duration.ZERO);
  }

  @Test
  void disabledFlagDeniesRecoveryEvenForAnOpenWindow() {
    var enabled = new AtomicBoolean(true);
    var grace = new JoinMovementGrace(enabled::get);
    grace.begin(PLAYER, JOINED);
    enabled.set(false);
    assertThat(grace.tryRecover(PLAYER, JOINED.plusSeconds(1))).isEmpty();
  }
}
