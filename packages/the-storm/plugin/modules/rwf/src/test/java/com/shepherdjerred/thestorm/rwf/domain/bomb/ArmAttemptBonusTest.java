package com.shepherdjerred.thestorm.rwf.domain.bomb;

import static com.shepherdjerred.thestorm.rwf.testing.Samples.ALICE;
import static com.shepherdjerred.thestorm.rwf.testing.Samples.BOB;
import static com.shepherdjerred.thestorm.rwf.testing.Samples.T0;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.rwf.domain.combatant.TeamColor;
import com.shepherdjerred.thestorm.rwf.domain.match.MatchEvent;
import com.shepherdjerred.thestorm.rwf.testing.Samples;
import java.util.Optional;
import org.junit.jupiter.api.Test;

final class ArmAttemptBonusTest {

  @Test
  void bonusSecondsShavesTimeOffArmingAndStacksWithFuseBonus() {
    var redBomb = Bomb.at(Samples.teamBomb("red-1", TeamColor.RED, Samples.RED_BOMB));
    var fuse = Optional.of(new FuseBonus(FuseType.BOMB_ARMING, 2));

    var step =
        redBomb
            .hold(new BombClick(ALICE, TeamColor.BLUE, fuse, T0, 2))
            .fold(
                ok -> ok,
                err -> {
                  throw new AssertionError("refused: " + err);
                });
    var attempt = step.bomb().state().attempts().getFirst();

    // BASE_SECONDS (10) - 1 (clicker) - 2 (fuse) - 2 (bonusSeconds) = 5.
    assertThat(attempt.secondsToFuse()).isEqualTo(5);
    assertThat(attempt.finishesAt()).isEqualTo(T0.plusSeconds(5));

    // A second hold sample by the same clicker does not subtract bonusSeconds again.
    var again =
        step.bomb()
            .hold(new BombClick(ALICE, TeamColor.BLUE, fuse, T0.plusMillis(200), 2))
            .fold(
                ok -> ok,
                err -> {
                  throw new AssertionError("refused: " + err);
                });
    assertThat(again.bomb().state().attempts().getFirst().secondsToFuse()).isEqualTo(5);
  }

  @Test
  void bonusSecondsShavesTimeOffDefusing() {
    var defuse =
        ArmAttempt.begin(TeamColor.RED, BombAction.DEFUSE, T0)
            .hold(ALICE, Optional.empty(), 2, T0)
            .hold(BOB, Optional.of(new FuseBonus(FuseType.BOMB_DEFUSING, 1)), 1, T0);

    // BASE_SECONDS (10) - 1 (Alice) - 2 (Alice bonus) - 1 (Bob) - 1 (Bob fuse) - 1 (Bob bonus) = 4.
    assertThat(defuse.secondsToFuse()).isEqualTo(4);
    assertThat(defuse.finishesAt()).isEqualTo(T0.plusSeconds(4));
  }

  @Test
  void convenienceConstructorsDefaultBonusSecondsToZero() {
    var click = new BombClick(ALICE, TeamColor.BLUE, Optional.empty(), T0);
    var clicked = new MatchEvent.BombClicked(ALICE, "red-1", T0);
    var held = new MatchEvent.BombHeld(ALICE, "red-1", T0);

    assertThat(click.bonusSeconds()).isZero();
    assertThat(clicked.bonusSeconds()).isZero();
    assertThat(held.bonusSeconds()).isZero();
  }

  @Test
  void negativeBonusSecondsIsRejected() {
    var attempt = ArmAttempt.begin(TeamColor.BLUE, BombAction.ARM, T0);

    assertThatThrownBy(() -> new BombClick(ALICE, TeamColor.BLUE, Optional.empty(), T0, -1))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> attempt.tap(ALICE, Optional.empty(), -1, T0))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> attempt.hold(ALICE, Optional.empty(), -2, T0))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new MatchEvent.BombClicked(ALICE, "red-1", T0, -1))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() -> new MatchEvent.BombHeld(ALICE, "red-1", T0, -1))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
