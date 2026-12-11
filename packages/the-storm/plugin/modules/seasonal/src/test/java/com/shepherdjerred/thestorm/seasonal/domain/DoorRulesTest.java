package com.shepherdjerred.thestorm.seasonal.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.LocalDate;
import java.util.List;
import java.util.Set;
import java.util.random.RandomGenerator;
import org.junit.jupiter.api.Test;

final class DoorRulesTest {

  private static final Occurrence VIGIL =
      AnnualWindow.parse("12-24", "01-01").startingIn("winter_vigil", 2026);
  private static final DoorSchedule ADVENT = new DoorSchedule.Advent();
  private static final DoorSchedule DAILY = new DoorSchedule.Daily(2);

  @Test
  void adventDoorsOpenOneADayAcrossNewYear() {
    var christmasEve = LocalDate.of(2026, 12, 24);

    assertThat(DoorRules.unlocked(ADVENT, VIGIL, 0, christmasEve)).isTrue();
    assertThat(DoorRules.unlocked(ADVENT, VIGIL, 1, christmasEve)).isFalse();
    assertThat(DoorRules.opensOn(ADVENT, VIGIL, 8)).isEqualTo(LocalDate.of(2027, 1, 1));
    assertThat(DoorRules.unlocked(ADVENT, VIGIL, 8, LocalDate.of(2027, 1, 1))).isTrue();
    assertThat(DoorRules.unlocked(DAILY, VIGIL, 8, christmasEve)).isTrue();
  }

  @Test
  void dailyVisitsCountPerDayAndAdventVisitsPerEvent() {
    var day = LocalDate.of(2026, 10, 28);

    assertThat(DoorRules.period(DAILY, day)).isEqualTo("2026-10-28");
    assertThat(DoorRules.period(ADVENT, day)).isEqualTo(DoorRules.WHOLE_EVENT);
    assertThat(DoorRules.claim(DAILY, Set.of(), 0)).isEqualTo(DoorRules.Status.GRANTED);
    assertThat(DoorRules.claim(DAILY, Set.of(0), 0)).isEqualTo(DoorRules.Status.ALREADY_VISITED);
    assertThat(DoorRules.claim(DAILY, Set.of(0, 1), 2)).isEqualTo(DoorRules.Status.DAILY_LIMIT);
    assertThat(DoorRules.claim(ADVENT, Set.of(0, 1, 2, 3), 4)).isEqualTo(DoorRules.Status.GRANTED);
  }

  @Test
  void drawsFollowTheirWeights() {
    var trick = new Outcome(Outcome.Kind.TRICK, 1, new Reward.Item("ROTTEN_FLESH", 1));
    var treat = new Outcome(Outcome.Kind.TREAT, 3, new Reward.Crystals(5));
    var outcomes = List.of(trick, treat);

    assertThat(DoorRules.draw(outcomes, fixed(0))).isEqualTo(trick);
    assertThat(DoorRules.draw(outcomes, fixed(1))).isEqualTo(treat);
    assertThat(DoorRules.draw(outcomes, fixed(3))).isEqualTo(treat);
  }

  /** A generator whose next bounded int is always {@code value}. */
  static RandomGenerator fixed(int value) {
    return new RandomGenerator() {
      @Override
      public long nextLong() {
        throw new UnsupportedOperationException();
      }

      @Override
      public int nextInt(int bound) {
        return value;
      }
    };
  }
}
