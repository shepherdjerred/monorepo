package com.shepherdjerred.thestorm.spells.domain.control;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.Arrays;
import org.junit.jupiter.api.Test;

/**
 * A frozen mob may do nothing: no target, no fuse, no AI, no gravity; being hit does not thaw it.
 */
final class FrozenKindTest {

  @Test
  void aFrozenMobIsHeldCompletely() {
    var frozen = ControlKind.FROZEN;

    assertThat(frozen.refusesTarget(true)).isTrue();
    assertThat(frozen.refusesTarget(false)).isTrue();
    assertThat(frozen.stopsFuse()).isTrue();
    assertThat(frozen.pausesAi()).isTrue();
    assertThat(frozen.holdsStill()).isTrue();
    assertThat(frozen.endsWhenHurt()).isFalse();
  }

  @Test
  void onlyFreezingHoldsAMobStill() {
    assertThat(Arrays.stream(ControlKind.values()).filter(ControlKind::holdsStill))
        .containsExactly(ControlKind.FROZEN);
  }
}
