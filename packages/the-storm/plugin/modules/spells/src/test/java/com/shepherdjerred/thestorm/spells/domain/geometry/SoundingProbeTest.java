package com.shepherdjerred.thestorm.spells.domain.geometry;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;

final class SoundingProbeTest {

  @Test
  void findsGroundAndBedrockAndNoticesLavaUnderTheFirstSolidBlock() {
    var scan =
        SoundingProbe.down(
            64,
            0,
            y ->
                switch (y) {
                  case 62 -> SoundingProbe.Layer.GROUND;
                  case 48 -> SoundingProbe.Layer.LAVA;
                  case 5 -> SoundingProbe.Layer.BEDROCK;
                  default -> SoundingProbe.Layer.OPEN;
                });

    assertThat(scan.ground()).hasValue(2);
    assertThat(scan.bedrock()).hasValue(59);
    assertThat(scan.lava()).isTrue();
  }

  @Test
  void reportsDepthToTheVoidAndIgnoresLavaOutsideReach() {
    var scan =
        SoundingProbe.down(
            64, -64, y -> y == 47 ? SoundingProbe.Layer.LAVA : SoundingProbe.Layer.OPEN);

    assertThat(scan.ground()).isEmpty();
    assertThat(scan.bedrock()).isEmpty();
    assertThat(scan.worldFloor()).isEqualTo(128);
    assertThat(scan.lava()).isFalse();
  }
}
