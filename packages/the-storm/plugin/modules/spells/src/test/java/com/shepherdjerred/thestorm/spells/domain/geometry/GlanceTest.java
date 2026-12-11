package com.shepherdjerred.thestorm.spells.domain.geometry;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.assertj.core.api.Assertions.within;

import org.junit.jupiter.api.Test;

final class GlanceTest {

  private static final Vec3 BODY = new Vec3(0, 65, 0);

  @Test
  void aHeadOnArrowFliesBackOut() {
    var glanced = Glance.off(new Vec3(-2, 0, 0), BODY, new Vec3(0.3, 65, 0), 0.5);

    assertThat(glanced.x()).isCloseTo(1, within(1e-9));
    assertThat(glanced.z()).isCloseTo(0, within(1e-9));
  }

  @Test
  void aGlancingArrowKeepsItsSidewaysSpeed() {
    var glanced = Glance.off(new Vec3(-1, -0.2, 1), BODY, new Vec3(0.3, 65, 0), 1);

    assertThat(glanced.x()).isCloseTo(1, within(1e-9));
    assertThat(glanced.y()).isCloseTo(-0.2, within(1e-9));
    assertThat(glanced.z()).isCloseTo(1, within(1e-9));
  }

  @Test
  void aProjectileAlreadyLeavingOnlySlows() {
    var glanced = Glance.off(new Vec3(2, 0, 0), BODY, new Vec3(0.3, 65, 0), 0.5);

    assertThat(glanced).isEqualTo(new Vec3(1, 0, 0));
  }

  @Test
  void anImpactAtTheCentreTurnsItBack() {
    var glanced = Glance.off(new Vec3(0, 0, 3), BODY, BODY, 1);

    assertThat(glanced.z()).isCloseTo(-3, within(1e-9));
  }

  @Test
  void keepMustBeAShare() {
    assertThatThrownBy(() -> Glance.off(Vec3.ZERO, BODY, BODY, 1.5))
        .isInstanceOf(IllegalArgumentException.class);
  }
}
