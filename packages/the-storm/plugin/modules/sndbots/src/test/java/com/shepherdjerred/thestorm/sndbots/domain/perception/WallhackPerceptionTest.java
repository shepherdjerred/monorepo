package com.shepherdjerred.thestorm.sndbots.domain.perception;

import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.BLUE;
import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.RED;
import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.combatant;
import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.levers;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.geom.Facing;
import com.shepherdjerred.thestorm.sndbots.domain.geom.Vec3;
import com.shepherdjerred.thestorm.sndbots.domain.map.NavArtifact;
import com.shepherdjerred.thestorm.sndbots.domain.map.SyntheticMap;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantId;
import com.shepherdjerred.thestorm.sndbots.domain.world.CombatantView;
import com.shepherdjerred.thestorm.sndbots.domain.world.MatchPhase;
import com.shepherdjerred.thestorm.sndbots.domain.world.PoisonView;
import com.shepherdjerred.thestorm.sndbots.domain.world.WorldSnapshot;
import java.util.List;
import java.util.Set;
import java.util.SplittableRandom;
import org.junit.jupiter.api.Test;

/**
 * Wallhacks on the synthetic map: an enemy human within the awareness radius is known exactly
 * through the wall and behind the bot, and seen (so fought) wherever a real line reaches it; the
 * same scene without wallhacks shows neither.
 */
final class WallhackPerceptionTest {

  private static final NavArtifact NAV = SyntheticMap.bake();
  private static final CombatantId BEHIND = new CombatantId(2);
  private static final CombatantId WALLED = new CombatantId(3);

  /** A red viewer at x=10 looking east (+X is yaw -90). */
  private static CombatantView viewer() {
    return combatant(1, RED, new Vec3(10.5, 1, 5.5)).withFacing(new Facing(-90, 0));
  }

  private static WorldSnapshot world(List<CombatantView> views) {
    return new WorldSnapshot(
        10,
        MatchPhase.LIVE,
        views,
        List.of(),
        PoisonView.NONE,
        "synthetic",
        List.of(),
        List.of(),
        List.of(),
        List.of(),
        List.of());
  }

  private static Percept perceive(Set<CombatantId> revealed) {
    var perception =
        new Perception(
            new SenseContext(
                NAV.grid(), NAV.graph(), NAV.regions(), levers(0.8), List.of(), revealed));
    var self = viewer();
    var behind = combatant(2, BLUE, new Vec3(4.5, 1, 5.5));
    var walled = combatant(3, BLUE, new Vec3(22.5, 1, 5.5)).withNameTag(true, false);
    return perception.perceive(
        PerceptionState.EMPTY, self, world(List.of(self, behind, walled)), new SplittableRandom(1));
  }

  @Test
  void withoutWallhacksTheBotKnowsNeitherEnemy() {
    var percept = perceive(Set.of());
    assertThat(percept.visible()).isEmpty();
    assertThat(percept.state().memory().of(BEHIND)).isEmpty();
    assertThat(percept.state().memory().of(WALLED)).isEmpty();
  }

  @Test
  void wallhacksPlaceEveryRevealedEnemyExactlyAndSeeOnlyThoseInTheOpen() {
    var percept = perceive(Set.of(BEHIND, WALLED));
    assertThat(percept.visible()).extracting(CombatantView::id).containsExactly(BEHIND);
    var walled = percept.state().memory().of(WALLED).orElseThrow();
    assertThat(walled.pos()).isEqualTo(new Vec3(22.5, 1, 5.5));
    assertThat(walled.confidence()).isEqualTo(1);
    assertThat(walled.direct()).isFalse();
    assertThat(percept.state().memory().of(BEHIND).orElseThrow().direct()).isTrue();
  }

  @Test
  void wallhacksStopAtTheAwarenessRadius() {
    var perception =
        new Perception(
            new SenseContext(
                NAV.grid(), NAV.graph(), NAV.regions(), levers(0), List.of(), Set.of(WALLED)));
    var self = viewer();
    // Its name tag is hidden, so only the wallhacks could place it.
    var far =
        combatant(3, BLUE, new Vec3(10.5 + levers(0).awarenessRadius() + 1, 1, 5.5))
            .withNameTag(true, false);
    var percept =
        perception.perceive(
            PerceptionState.EMPTY, self, world(List.of(self, far)), new SplittableRandom(1));
    assertThat(percept.state().memory().of(WALLED)).isEmpty();
  }
}
