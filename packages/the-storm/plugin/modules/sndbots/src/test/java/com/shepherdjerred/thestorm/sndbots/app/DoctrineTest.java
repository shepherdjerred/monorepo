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
}
