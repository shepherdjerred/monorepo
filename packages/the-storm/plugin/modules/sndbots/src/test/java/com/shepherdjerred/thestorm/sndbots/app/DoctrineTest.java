package com.shepherdjerred.thestorm.sndbots.app;

import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.levers;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.SyntheticMap;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Perception;
import com.shepherdjerred.thestorm.sndbots.domain.perception.SenseContext;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Archetype;
import com.shepherdjerred.thestorm.sndbots.domain.personality.Style;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.TacticsContext;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Wayfinder;
import com.shepherdjerred.thestorm.sndbots.domain.world.Kit;
import com.shepherdjerred.thestorm.sndbots.domain.world.TeamId;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.junit.jupiter.api.Test;

final class DoctrineTest {

  @Test
  void onlyBotsOnChangingGroundSeeItAsItIs() {
    var nav = SyntheticMap.bake();
    var baked =
        new Perception(new SenseContext(nav.grid(), nav.graph(), nav.regions(), levers(0.8)));
    assertThat(Doctrine.BOMBS.senses(baked)).isSameAs(baked);
    var ground = new BlockGrid(nav.grid().bounds());
    var battle = new Doctrine(Optional.empty(), Wayfinder.AS_PLANNED, Optional.of(ground::publish));
    assertThat(battle.senses(baked).context().grid()).isSameAs(ground.now());
  }

  @Test
  void onlyBotsOnChangingGroundFightOnItAsItIs() {
    var nav = SyntheticMap.bake();
    var baked =
        new TacticsContext(
            nav,
            levers(0.8),
            new Style(0.5, 0.5, 0.5, 0.5),
            Kit.TROOPER,
            Archetype.TACTICIAN,
            Set.of(),
            1,
            null);

    assertThat(Doctrine.BOMBS.plans(baked)).isSameAs(baked);
    var ground = new BlockGrid(nav.grid().bounds());
    var battle = new Doctrine(Optional.empty(), Wayfinder.AS_PLANNED, Optional.of(ground::publish));
    assertThat(battle.plans(baked)).isEqualTo(baked.over(ground.now()));
  }

  @Test
  void theSidesOfABattleTakeTurnsToBeDealtTheirPositions() {
    var battle =
        new Doctrine(
            Optional.of((board, situation, alive) -> List.of()),
            Wayfinder.AS_PLANNED,
            Optional.empty());
    assertThat(deals(battle, 0)).isEqualTo(List.of(List.of(0L, 15L, 30L), List.of(0L, 8L, 23L)));
    // Dealing one early, for a bot that has just joined, does not put them in step again.
    assertThat(deals(battle, 20))
        .isEqualTo(List.of(List.of(20L, 30L, 45L), List.of(20L, 23L, 38L)));
  }

  @Test
  void onlyTheSideDealtLongestAgoIsDealtWhenBothWantIt() {
    var battle =
        new Doctrine(
            Optional.of((board, situation, alive) -> List.of()),
            Wayfinder.AS_PLANNED,
            Optional.empty());
    assertThat(battle.turns(List.of(9L, 4L), last -> last)).containsExactly(4L);
    assertThat(battle.turns(List.of(9L), last -> last)).containsExactly(9L);
    assertThat(battle.turns(List.<Long>of(), last -> last)).isEmpty();
  }

  @Test
  void theTeamsOfABombMatchAreDealtTogether() {
    assertThat(Doctrine.BOMBS.turns(List.of(9L, 4L), last -> last)).containsExactly(9L, 4L);
    assertThat(deals(Doctrine.BOMBS, 3)).containsOnly(List.of(3L, 18L, 33L));
  }

  /** When each of two teams, both first dealt at {@code first}, is dealt three times. */
  private static List<List<Long>> deals(Doctrine doctrine, long first) {
    var teams = List.of(new TeamId("attackers"), new TeamId("defenders"));
    return teams.stream()
        .map(team -> {
          var ticks = new ArrayList<Long>();
          var last = Cadence.NEVER;
          for (var tick = first; ticks.size() < 3; tick++) {
            if (!Cadence.due(last, tick, 15)) continue;
            ticks.add(tick);
            last = doctrine.dealt(team, Set.copyOf(teams), tick, 15);
          }
          return List.copyOf(ticks);
        })
        .toList();
  }
}
