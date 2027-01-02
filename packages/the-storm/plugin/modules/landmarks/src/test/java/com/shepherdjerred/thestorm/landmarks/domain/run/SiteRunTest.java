package com.shepherdjerred.thestorm.landmarks.domain.run;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Duration;
import java.time.Instant;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class SiteRunTest {
  private static final Instant NOW = Instant.parse("2026-11-07T12:00:00Z");
  private static final RunRules RULES =
      new RunRules(2, Duration.ofMinutes(1), Duration.ofMinutes(30));
  private static final UUID ANN = new UUID(0, 1);
  private static final UUID BEN = new UUID(0, 2);
  private static final UUID CAT = new UUID(0, 3);

  private final SiteRun run = new SiteRun(RULES, Instant.EPOCH);

  private static Presence starting(UUID... players) {
    return new Presence(Set.of(players), Set.of(players));
  }

  private static Presence inside(UUID... players) {
    return new Presence(Set.of(), Set.of(players));
  }

  private static Instant after(long seconds) {
    return NOW.plusSeconds(seconds);
  }

  @Test
  void waitsUntilSomebodyIsNearTheStart() {
    assertThat(run.look(Presence.NOBODY, NOW)).isEmpty();
    assertThat(run.look(inside(ANN), NOW)).isEmpty();
    assertThat(run.phase()).isEqualTo(SiteRun.Phase.READY);

    assertThat(run.look(starting(ANN), NOW))
        .containsExactly(new Change.Started(), new Change.Joined(ANN), new Change.StepBegan(0));
    assertThat(run.phase()).isEqualTo(SiteRun.Phase.RUNNING);
  }

  @Test
  void aWinPaysEveryoneInsideAndRestsForHalfAnHour() {
    run.look(starting(ANN), NOW);
    run.look(inside(ANN, BEN), after(5));
    assertThat(run.stepDone(after(60))).containsExactly(new Change.StepBegan(1));
    run.close();

    assertThat(run.stepDone(after(120)))
        .containsExactly(new Change.Won(Set.of(ANN, BEN), after(120 + 1800)));
    assertThat(run.stepDone(after(121))).isEmpty();
    assertThat(run.look(starting(ANN), after(1000))).isEmpty();
    assertThat(run.look(starting(ANN), after(1919))).isEmpty();
    assertThat(run.look(starting(ANN), after(1920))).contains(new Change.Started());
  }

  @Test
  void peopleMayJoinUntilTheBossAppears() {
    run.look(starting(ANN), NOW);
    assertThat(run.look(inside(ANN, BEN), after(10))).containsExactly(new Change.Joined(BEN));
    run.close();

    assertThat(run.look(inside(ANN, BEN, CAT), after(20))).containsExactly(new Change.TooLate(CAT));
    assertThat(run.look(inside(ANN, BEN, CAT), after(21))).isEmpty();
    assertThat(run.fighting()).containsExactlyInAnyOrder(ANN, BEN);

    run.stepDone(after(30));
    assertThat(run.stepDone(after(40)))
        .containsExactly(new Change.Won(Set.of(ANN, BEN), after(40 + 1800)));
  }

  @Test
  void thoseWhoTakePartMayComeBackDuringTheBoss() {
    run.look(starting(ANN, BEN), NOW);
    run.close();
    run.fell(BEN);
    run.look(inside(ANN), after(10));
    assertThat(run.look(inside(ANN, BEN), after(40))).isEmpty();
    assertThat(run.fighting()).contains(BEN);
  }

  @Test
  void aWipeStartsOverAfterAMinute() {
    run.look(starting(ANN, BEN), NOW);
    run.stepDone(after(10));
    run.close();
    run.fell(ANN);
    run.fell(BEN);
    assertThat(run.look(Presence.NOBODY, after(20))).isEmpty();
    assertThat(run.look(Presence.NOBODY, after(79))).isEmpty();
    assertThat(run.look(Presence.NOBODY, after(80))).containsExactly(new Change.Abandoned());
    assertThat(run.phase()).isEqualTo(SiteRun.Phase.READY);
    assertThat(run.members()).containsExactlyInAnyOrder(ANN, BEN);

    // The next attempt is a new one, open to everyone.
    assertThat(run.look(starting(CAT), after(81)))
        .containsExactly(new Change.Started(), new Change.Joined(CAT), new Change.StepBegan(0));
    assertThat(run.members()).containsExactly(CAT);
    assertThat(run.step()).isZero();
  }

  @Test
  void leavingForLessThanAMinuteChangesNothing() {
    run.look(starting(ANN), NOW);
    run.stepDone(after(10));
    run.look(Presence.NOBODY, after(20));
    assertThat(run.look(inside(ANN), after(79))).isEmpty();
    run.look(Presence.NOBODY, after(90));
    assertThat(run.look(Presence.NOBODY, after(149))).isEmpty();
    assertThat(run.step()).isEqualTo(1);
    assertThat(run.phase()).isEqualTo(SiteRun.Phase.RUNNING);
  }

  @Test
  void aLateVisitorDoesNotKeepARunAlive() {
    run.look(starting(ANN), NOW);
    run.close();
    run.look(inside(CAT), after(10));
    assertThat(run.look(inside(CAT), after(70))).containsExactly(new Change.Abandoned());
  }

  @Test
  void whoeverFellInTheLastFightIsPaidAndWhoeverLeftIsNot() {
    run.look(starting(ANN, BEN, CAT), NOW);
    run.stepDone(after(10));
    run.close();
    run.fell(BEN);
    run.look(inside(ANN), after(20));
    assertThat(run.stepDone(after(30)))
        .containsExactly(new Change.Won(Set.of(ANN, BEN), after(30 + 1800)));
  }

  @Test
  void fallingInAnEarlierStepPaysNothing() {
    run.look(starting(ANN, BEN), NOW);
    run.fell(BEN);
    run.look(inside(ANN), after(5));
    run.stepDone(after(10));
    assertThat(run.stepDone(after(20)))
        .containsExactly(new Change.Won(Set.of(ANN), after(20 + 1800)));
  }

  @Test
  void aRestartKeepsTheRestButNotTheRun() {
    run.look(starting(ANN), NOW);
    run.stepDone(after(10));
    var restarted = new SiteRun(RULES, Instant.EPOCH);
    assertThat(restarted.look(starting(ANN), after(20))).contains(new Change.StepBegan(0));

    var resting = new SiteRun(RULES, after(600));
    assertThat(resting.look(starting(ANN), after(20))).isEmpty();
    assertThat(resting.phase()).isEqualTo(SiteRun.Phase.RESTING);
    assertThat(resting.ready()).isEqualTo(after(600));
  }

  @Test
  void twoSitesRunApart() {
    var other = new SiteRun(RULES, Instant.EPOCH);
    run.look(starting(ANN), NOW);
    other.look(starting(BEN), NOW);
    run.stepDone(after(10));
    run.look(Presence.NOBODY, after(10));
    other.look(inside(BEN), after(10));
    assertThat(run.look(Presence.NOBODY, after(70))).containsExactly(new Change.Abandoned());
    assertThat(other.look(inside(BEN), after(70))).isEmpty();
    assertThat(other.step()).isZero();
    assertThat(List.copyOf(other.members())).containsExactly(BEN);
  }

  @Test
  void rulesAndPresenceAreChecked() {
    assertThatThrownBy(() -> new RunRules(0, Duration.ofMinutes(1), Duration.ofMinutes(1)))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new Presence(Set.of(ANN), Set.of()))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
