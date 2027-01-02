package com.shepherdjerred.thestorm.sndbots.app;

import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.RED;
import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.combatant;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavArtifact;
import com.shepherdjerred.thestorm.sndbots.domain.map.SyntheticMap;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Percept;
import com.shepherdjerred.thestorm.sndbots.domain.perception.PerceptionState;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Situation;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Wayfinder;
import com.shepherdjerred.thestorm.sndbots.domain.team.Role;
import com.shepherdjerred.thestorm.sndbots.domain.team.SlotDealer;
import com.shepherdjerred.thestorm.sndbots.domain.team.Strategy;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.MatchPhase;
import com.shepherdjerred.thestorm.sndbots.domain.world.PoisonView;
import com.shepherdjerred.thestorm.sndbots.domain.world.WorldSnapshot;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

/** Only a bomb match has a last survivor, who creeps about: in a battle the fallen come back. */
final class ThinkMatchTest {
  private static final NavArtifact NAV = SyntheticMap.bake();
  private static final CombatantView SELF = combatant(1, RED, new Vec3(10.5, 1, 5.5));
  private static final CombatantView MATE = combatant(2, RED, new Vec3(12.5, 1, 5.5));

  /** Whether {@link #SELF} is the last of {@code team}, on a board that has been in use. */
  private static boolean last(Doctrine doctrine, Strategy strategy, List<CombatantView> team) {
    var board =
        ThinkMatch.begin(0, 42, NAV, doctrine)
            .board(RED, strategy)
            .withRoles(Map.of(), 1)
            .claimCover(SELF.id(), 3)
            .releaseCover(SELF.id())
            .forget(MATE.id())
            .dropNotes(_ -> false);
    var world =
        new WorldSnapshot(
            10,
            MatchPhase.LIVE,
            team,
            List.of(),
            PoisonView.NONE,
            NAV.mapId(),
            List.of(),
            List.of(),
            List.of(),
            List.of(),
            List.of());
    var percept = new Percept(PerceptionState.EMPTY, List.of(), 10);
    return new Situation(SELF, world, percept, board, Role.ROTATE).isLastAlive();
  }

  @ParameterizedTest
  @EnumSource(Strategy.class)
  void theOnlyOneLeftInABombMatchIsTheLast(Strategy strategy) {
    assertThat(last(Doctrine.BOMBS, strategy, List.of(SELF))).isTrue();
    assertThat(last(Doctrine.BOMBS, strategy, List.of(SELF, MATE))).isFalse();
  }

  @Test
  void nobodyIsEverTheLastInABattle() {
    SlotDealer dealer = (_, _, _) -> List.of();
    var battle = new Doctrine(Optional.of(dealer), Wayfinder.AS_PLANNED, Optional.empty());
    assertThat(last(battle, Strategy.RUSH, List.of(SELF))).isFalse();
  }
}
