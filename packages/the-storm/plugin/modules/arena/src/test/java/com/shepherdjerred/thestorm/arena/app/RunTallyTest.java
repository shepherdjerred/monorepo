package com.shepherdjerred.thestorm.arena.app;

import static com.shepherdjerred.thestorm.arena.testing.Samples.ALICE;
import static com.shepherdjerred.thestorm.arena.testing.Samples.BOB;
import static com.shepherdjerred.thestorm.arena.testing.Samples.CAROL;
import static com.shepherdjerred.thestorm.arena.testing.Samples.T0;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatIllegalArgumentException;
import static org.assertj.core.api.Assertions.assertThatIllegalStateException;

import com.shepherdjerred.thestorm.arena.app.RunTally.Entrant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.Test;

final class RunTallyTest {

  private static Entrant human(UUID id, String name) {
    return new Entrant(new ArenaRun.Who(id, name, Optional.of("medic")), true);
  }

  private static RunTally tally(Entrant... entrants) {
    return new RunTally(
        new ArenaRun.Arena("settlement", ArenaRun.Mode.SURVIVAL), T0, List.of(entrants));
  }

  private static ArenaRun.Fighter only(RunTally tally) {
    tally.end(T0.plusSeconds(60), false);
    return tally.run().orElseThrow().fighters().getFirst();
  }

  @Test
  void aRevivedDownIsNotADeathButAnUnansweredOneIs() {
    var revived = tally(human(ALICE, "Alice"));
    revived.reached(ALICE, 1);
    revived.downed(ALICE);
    revived.revived(ALICE);
    assertThat(only(revived).combat().deaths()).isZero();

    var unanswered = tally(human(ALICE, "Alice"));
    unanswered.reached(ALICE, 1);
    unanswered.downed(ALICE);
    assertThat(only(unanswered).combat().deaths()).isEqualTo(1);
  }

  @Test
  void bleedingOutIsOneDeathAndEveryLaterDeathCountsToo() {
    var tally = tally(human(ALICE, "Alice"));
    tally.reached(ALICE, 1);
    tally.downed(ALICE);
    tally.died(ALICE);
    tally.reached(ALICE, 2);
    tally.downed(ALICE);

    assertThat(only(tally))
        .satisfies(alice -> {
          assertThat(alice.combat().deaths()).isEqualTo(2);
          assertThat(alice.reached()).isEqualTo(2);
        });
  }

  @Test
  void anArenaWithoutClassesReportsNone() {
    var tally = tally(new Entrant(new ArenaRun.Who(ALICE, "Alice", Optional.empty()), true));
    tally.reached(ALICE, 1);

    assertThat(only(tally).who().arenaClass()).isEmpty();
  }

  @Test
  void leavesOutBotsResetPlayersAndAnyoneGoneBeforeTheFirstWave() {
    var tally =
        tally(
            human(ALICE, "Alice"),
            new Entrant(new ArenaRun.Who(BOB, "Bot", Optional.of("medic")), false),
            human(CAROL, "Carol"));
    tally.reached(ALICE, 1);
    tally.reached(BOB, 3);
    tally.killed(BOB);
    tally.end(T0, false);

    assertThat(tally.run().orElseThrow().fighters())
        .extracting(fighter -> fighter.who().id())
        .containsExactly(ALICE);
    assertThat(tally.run().orElseThrow().furthest()).isEqualTo(1);
    tally.forget(ALICE);
    assertThat(tally.run()).isEmpty();
  }

  @Test
  void waitsForPayoutsStillOnTheirWay() {
    var tally = tally(human(ALICE, "Alice"));
    tally.reached(ALICE, 10);
    tally.payoutStarted();
    tally.payoutStarted();
    tally.end(T0, false);
    assertThat(tally.settled()).isFalse();

    tally.payoutSettled(ALICE, 5, true);
    tally.payoutSettled(ALICE, 0, true);

    assertThat(tally.settled()).isTrue();
    assertThat(tally.run().orElseThrow().fighters())
        .singleElement()
        .satisfies(alice -> {
          assertThat(alice.earned().crystals()).isEqualTo(5);
          assertThat(alice.earned().vaults()).isEqualTo(1);
        });
  }

  @Test
  void impossibleReportsFailLoudly() {
    var tally = tally(human(ALICE, "Alice"));
    assertThatIllegalArgumentException().isThrownBy(() -> tally.killed(BOB));
    assertThatIllegalArgumentException().isThrownBy(() -> tally.survivalXp(ALICE, 0));
    assertThatIllegalStateException().isThrownBy(() -> tally.revived(ALICE));
    assertThatIllegalStateException().isThrownBy(tally::run);
    tally.end(T0, false);
    assertThatIllegalStateException().isThrownBy(() -> tally.killed(ALICE));
    assertThatIllegalStateException().isThrownBy(() -> tally.end(T0, false));
  }
}
