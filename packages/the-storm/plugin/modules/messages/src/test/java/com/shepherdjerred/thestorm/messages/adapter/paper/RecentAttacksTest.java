package com.shepherdjerred.thestorm.messages.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.messages.domain.DeathFacts.Sequence;
import java.time.Instant;
import java.util.UUID;
import net.kyori.adventure.text.Component;
import org.junit.jupiter.api.Test;

final class RecentAttacksTest {
  private static final Instant NOW = Instant.parse("2026-01-01T00:00:00Z");

  private final RecentAttacks history = new RecentAttacks();
  private final UUID victim = UUID.randomUUID();
  private final UUID skeleton = UUID.randomUUID();
  private final UUID zombie = UUID.randomUUID();

  @Test
  void aLaterAttackerReplacesAnEarlierPushEvenInTheSameTick() {
    record(skeleton, Sequence.KNOCKED, 1);
    record(zombie, Sequence.HIT, 1);
    assertThat(history.endLife(victim, NOW))
        .get()
        .extracting(RecentAttacks.Attack::actor)
        .isEqualTo(zombie);
  }

  @Test
  void aKnockbackSurvivesTheMatchingDamageCallbackButOnlyForThisLife() {
    record(skeleton, Sequence.KNOCKED, 1);
    record(skeleton, Sequence.HIT, 1);
    assertThat(history.endLife(victim, NOW.plusSeconds(9)))
        .get()
        .extracting(RecentAttacks.Attack::sequence)
        .isEqualTo(Sequence.KNOCKED);
    assertThat(history.endLife(victim, NOW.plusSeconds(9))).isEmpty();
  }

  @Test
  void ordinaryArrowKnockbackKeepsTheMoreSpecificShot() {
    record(skeleton, Sequence.SHOT, 1);
    record(skeleton, Sequence.KNOCKED, 1);
    assertThat(history.endLife(victim, NOW))
        .get()
        .extracting(RecentAttacks.Attack::sequence)
        .isEqualTo(Sequence.SHOT);
  }

  @Test
  void nineObservationsInOneTickEvictTheOldestOne() {
    record(zombie, Sequence.KNOCKED, 1);
    for (int i = 0; i < 8; i++) {
      record(zombie, Sequence.HIT, 1);
    }
    assertThat(history.endLife(victim, NOW))
        .get()
        .extracting(RecentAttacks.Attack::sequence)
        .isEqualTo(Sequence.HIT);
  }

  @Test
  void anExpiredOrClearedLifeCanNeverSupplyTheAttacker() {
    record(zombie, Sequence.KNOCKED, 1);
    assertThat(history.endLife(victim, NOW.plusSeconds(10))).isEmpty();
    record(skeleton, Sequence.SHOT, 2);
    history.clear(victim);
    assertThat(history.endLife(victim, NOW)).isEmpty();
  }

  private void record(UUID actor, Sequence kind, int tick) {
    history.record(
        victim, new RecentAttacks.Attack(actor, Component.text("attacker"), kind, NOW, tick));
  }
}
