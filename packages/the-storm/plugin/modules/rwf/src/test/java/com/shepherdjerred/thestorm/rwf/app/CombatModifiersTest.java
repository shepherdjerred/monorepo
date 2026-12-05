package com.shepherdjerred.thestorm.rwf.app;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.UUID;
import org.junit.jupiter.api.Test;

final class CombatModifiersTest {

  @Test
  void noneIsTheIdentityModifier() {
    var player = UUID.fromString("00000000-0000-0000-0000-00000000000a");
    var other = UUID.fromString("00000000-0000-0000-0000-00000000000b");

    assertThat(CombatModifiers.NONE.incomingDamageMultiplier(player)).isEqualTo(1.0);
    assertThat(CombatModifiers.NONE.incomingDamageMultiplier(other)).isEqualTo(1.0);
    assertThat(CombatModifiers.NONE.bonusFuseSeconds(player, "red-1")).isZero();
    assertThat(CombatModifiers.NONE.bonusFuseSeconds(other, "nuke-1")).isZero();
  }
}
