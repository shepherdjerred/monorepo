package com.shepherdjerred.thestorm.arena.domain.boss;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.arena.domain.geometry.Point;
import com.shepherdjerred.thestorm.arena.domain.wave.AbilityType;
import org.junit.jupiter.api.Test;

final class BossMechanicRulesTest {

  @Test
  void shockwaveRingHitsGroundedPlayersOnBandAndMissesJumpers() {
    var origin = new Point(0, 42, 0);

    assertThat(BossMechanicRules.hitByShockwaveRing(origin, new Point(6.0, 42.0, 0), 6.0))
        .as("grounded fighter on ring band is hit")
        .isTrue();
    assertThat(BossMechanicRules.hitByShockwaveRing(origin, new Point(6.0, 43.0, 0), 6.0))
        .as("jumping fighter clears the shockwave ring")
        .isFalse();
    assertThat(BossMechanicRules.hitByShockwaveRing(origin, new Point(2.0, 42.0, 0), 6.0))
        .as("fighter well inside the ring is safe")
        .isFalse();
  }

  @Test
  void sonicCorridorHitsInLineAndMissesSidesteppedOrBehindTargets() {
    var beam = new BossMechanicRules.Beam(new Point(0, 42, 0), 1, 0, 16);

    assertThat(BossMechanicRules.hitBySonicCorridor(beam, new Point(8, 42, 0.5))).isTrue();
    assertThat(BossMechanicRules.hitBySonicCorridor(beam, new Point(8, 42, 3.0)))
        .as("sidestepping clears the beam")
        .isFalse();
    assertThat(BossMechanicRules.hitBySonicCorridor(beam, new Point(-3, 42, 0)))
        .as("behind boss is safe")
        .isFalse();
    assertThat(BossMechanicRules.hitBySonicCorridor(beam, new Point(20, 42, 0)))
        .as("beyond corridor length is safe")
        .isFalse();
  }

  @Test
  void rootSnareHitsGroundedTargetsInRadiusAndMissesJumpers() {
    var origin = new Point(10, 42, 10);

    assertThat(BossMechanicRules.hitByRootSnare(origin, new Point(13, 42.0, 10), 6.0)).isTrue();
    assertThat(BossMechanicRules.hitByRootSnare(origin, new Point(13, 42.9, 10), 6.0)).isFalse();
    assertThat(BossMechanicRules.hitByRootSnare(origin, new Point(20, 42.0, 10), 6.0)).isFalse();
  }

  @Test
  void everyBossAbilityHasANonBlankTelegraphWarning() {
    for (var type : AbilityType.values()) {
      assertThat(BossTactics.warning(type)).as(type.name()).isNotBlank();
    }
  }
}
