package com.shepherdjerred.thestorm.sndbots.domain.tactics;

import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.BLUE;
import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.combatant;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.world.Option;
import java.util.EnumMap;
import java.util.Map;
import org.junit.jupiter.api.Test;

/** Which fights the squad a human leads picks. The human looks towards higher z. */
final class FollowingTest {

  private static final Vec3 BESIDE = Led.OPEN.plus(3, 0, -1);

  private static Situation at(Vec3 bot, Vec3 enemy) {
    return Led.situations(Led.squad(bot), 0, combatant(5, BLUE, enemy)).getFirst();
  }

  /** What is left of the wish to fight and to go back to the leader, each of which was 0.8. */
  private static Map<Option, Double> heeded(Situation situation) {
    var scores = new EnumMap<Option, Double>(Option.class);
    scores.put(Option.ENGAGE, 0.8);
    scores.put(Option.HUNT, 0.8);
    scores.put(Option.TAKE_SLOT, 0.8);
    Following.heed(scores, situation);
    return scores;
  }

  @Test
  void itFightsWhoeverComesToItsLeaderButHuntsNobody() {
    var situation = at(BESIDE, Led.OPEN.plus(-4, 0, -2));
    assertThat(heeded(situation)).containsEntry(Option.ENGAGE, 0.8).containsEntry(Option.HUNT, 0.0);
    assertThat(Following.leaves(Option.ENGAGE, situation)).isFalse();
  }

  @Test
  void itLeavesAnEnemyFurtherOffAlone() {
    var situation = at(BESIDE, Led.OPEN.plus(-10, 0, 0));
    assertThat(heeded(situation))
        .containsEntry(Option.ENGAGE, 0.0)
        .containsEntry(Option.TAKE_SLOT, 0.8);
    assertThat(Following.leaves(Option.ENGAGE, situation)).isTrue();
  }

  @Test
  void itLeavesWhoeverItsLeaderAimsAtToThemUnlessTheEnemyIsUponIt() {
    assertThat(heeded(at(BESIDE, Led.OPEN.plus(0, 0, 5)))).containsEntry(Option.ENGAGE, 0.0);
    assertThat(heeded(at(Led.OPEN.plus(3, 0, 1), Led.OPEN.plus(1, 0, 2))))
        .containsEntry(Option.ENGAGE, 0.8);
  }

  @Test
  void itGoesBackToALeaderItHasStrayedFromUnlessAnEnemyIsUponIt() {
    var astray = Led.OPEN.plus(-9, 0, 0);
    var back = heeded(at(astray, astray.plus(0, 0, -6)));
    assertThat(back.getOrDefault(Option.TAKE_SLOT, 0.0)).isGreaterThan(1);
    assertThat(heeded(at(astray, astray.plus(0, 0, -2)))).containsEntry(Option.ENGAGE, 0.8);
  }

  @Test
  void itFightsFromTheSideWhenItStandsBeforeItsLeadersAim() {
    var enemy = Led.OPEN.plus(0, 0, 6);
    var aside = Following.flank(at(Led.OPEN.plus(0.5, 0, 4), enemy), enemy).orElseThrow();
    assertThat(aside.z()).isEqualTo(enemy.z());
    assertThat(aside.x()).isGreaterThan(enemy.x() + 2);
    assertThat(Following.flank(at(BESIDE, enemy), enemy)).isEmpty();
  }
}
