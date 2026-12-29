package com.shepherdjerred.thestorm.towns.domain.protection;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.towns.domain.Fixtures;
import com.shepherdjerred.thestorm.towns.domain.land.ClaimFlag;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

final class MarketTest {
  private final ProtectionEngine engine =
      new ProtectionEngine(Fixtures.trust(), PvpPreferences.EVERYONE);

  @ParameterizedTest
  @EnumSource(Subject.class)
  void tradingAndRidingNeverPermitHarmingOrTaking(Subject subject) {
    if (subject == Subject.ANY) {
      org.assertj.core.api.Assertions.assertThatIllegalArgumentException()
          .isThrownBy(() -> new Act(Action.INTERACT_ENTITY, subject));
      return;
    }
    var land = Fixtures.land(Fixtures.TOWN_A, ClaimFlag.PUBLIC_ENTITIES);
    var visitor = Actor.player(Fixtures.NOMAD);
    assertThat(engine.decide(visitor, new Act(Action.INTERACT_ENTITY, subject), land).isAllowed())
        .isEqualTo(subject == Subject.VILLAGER || subject == Subject.VEHICLE);
    assertThat(engine.decide(visitor, new Act(Action.DAMAGE_ENTITY, subject), land).isAllowed())
        .isFalse();
    assertThat(engine.decide(visitor, new Act(Action.OPEN_CONTAINER, subject), land).isAllowed())
        .isFalse();
    assertThat(engine.decide(visitor, new Act(Action.PLACE_ENTITY, subject), land).isAllowed())
        .isFalse();
    assertThat(engine.decide(visitor, new Act(Action.USE_REDSTONE, subject), land).isAllowed())
        .isFalse();
  }
}
