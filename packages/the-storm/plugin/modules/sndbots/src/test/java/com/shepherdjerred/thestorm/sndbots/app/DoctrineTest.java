package com.shepherdjerred.thestorm.sndbots.app;

import static com.shepherdjerred.thestorm.sndbots.domain.Fixtures.levers;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.sndbots.domain.map.BlockGrid;
import com.shepherdjerred.thestorm.sndbots.domain.map.SyntheticMap;
import com.shepherdjerred.thestorm.sndbots.domain.perception.Perception;
import com.shepherdjerred.thestorm.sndbots.domain.perception.SenseContext;
import com.shepherdjerred.thestorm.sndbots.domain.tactics.Wayfinder;
import java.util.Optional;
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
}
