package com.shepherdjerred.thestorm.sndbots.domain.battle;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.Fixtures;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Percept;
import com.shepherdjerred.thestorm.sndbots.domain.perception.PerceptionState;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Situation;
import com.shepherdjerred.thestorm.sndbots.domain.team.Blackboard;
import com.shepherdjerred.thestorm.sndbots.domain.team.Role;
import com.shepherdjerred.thestorm.sndbots.domain.team.Strategy;
import com.shepherdjerred.thestorm.sndbots.domain.world.MatchPhase;
import com.shepherdjerred.thestorm.sndbots.domain.world.PoisonView;
import com.shepherdjerred.thestorm.sndbots.domain.world.WorldSnapshot;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.Test;

/** How far from its player a bot goes on after an enemy it sees. */
final class ChaseTest {
  private static final Vec3 PLAYER = at(0);

  private final Chase chase = new Chase();
  private long tick;

  private static Vec3 at(double x) {
    return new Vec3(x, 64, 0);
  }

  /** Whether a bot at {@code bot} goes after an enemy at {@code enemy}. */
  private boolean goes(double bot, double enemy, Optional<Vec3> player) {
    tick += 5;
    var self = Fixtures.combatant(1, Fixtures.RED, at(bot));
    var foe = Fixtures.combatant(9, Fixtures.BLUE, at(enemy));
    var snapshot =
        new WorldSnapshot(
            tick,
            MatchPhase.LIVE,
            List.of(self, foe),
            List.of(),
            PoisonView.NONE,
            "made",
            List.of(),
            List.of(),
            List.of(),
            List.of(),
            List.of());
    var situation =
        new Situation(
            self,
            snapshot,
            new Percept(PerceptionState.EMPTY, List.of(foe), tick),
            Blackboard.open(Fixtures.RED, Strategy.RUSH),
            Role.ROTATE);
    return chase.on(situation, player).isPresent();
  }

  private boolean goes(double bot, double enemy) {
    return goes(bot, enemy, Optional.of(PLAYER));
  }

  @Test
  void aBotGoesOnUntilItsPlayerIsFarOff() {
    assertThat(goes(13, 18)).isTrue();
    assertThat(goes(16, 18)).isFalse();
  }

  /** It would only be called off again, wherever on its way back it turned. */
  @Test
  void onceCalledOffItDoesNotTurnBackForAnEnemyFarFromItsPlayer() {
    assertThat(goes(16, 18)).isFalse();
    for (var bot = 15; bot >= 8; bot--) {
      assertThat(goes(bot, 18)).as("18 off, from %d", bot).isFalse();
      assertThat(goes(bot, 13)).as("13 off, from %d", bot).isFalse();
    }
  }

  @Test
  void onceCalledOffItStillGoesForAnEnemyByItsPlayerAndIsThenItsOwnMasterAgain() {
    assertThat(goes(16, 18)).isFalse();
    assertThat(goes(14, 10)).isTrue();
    assertThat(goes(13, 18)).isTrue();
  }

  @Test
  void aBotWithoutAPlayerIsNotCalledOff() {
    assertThat(goes(40, 45, Optional.empty())).isTrue();
  }
}
