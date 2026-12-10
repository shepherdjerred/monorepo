package com.shepherdjerred.thestorm.spells.domain.temporary;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Instant;
import org.junit.jupiter.api.Test;

/** Emberwalk's lava mode: only still lava, and a revert always puts the lava back. */
final class LavaReplaceabilityTest {

  private static final BlockFacts LAVA = new BlockFacts(BlockFacts.Kind.LAVA_SOURCE, false, false);

  @Test
  void lavaModeReplacesOnlyStillLava() {
    assertThat(Replaceability.canReplace(LAVA, Replaceability.Mode.LAVA)).isTrue();
    assertThat(Replaceability.canReplace(BlockFacts.air(), Replaceability.Mode.LAVA)).isFalse();
    assertThat(
            Replaceability.canReplace(
                new BlockFacts(BlockFacts.Kind.WATER_SOURCE, false, false),
                Replaceability.Mode.LAVA))
        .isFalse();
    assertThat(
            Replaceability.canReplace(
                new BlockFacts(BlockFacts.Kind.OTHER, false, false), Replaceability.Mode.LAVA))
        .isFalse();
  }

  @Test
  void noOtherModeReplacesLava() {
    assertThat(Replaceability.canReplace(LAVA, Replaceability.Mode.OPEN_SPACE)).isFalse();
    assertThat(Replaceability.canReplace(LAVA, Replaceability.Mode.WATER)).isFalse();
  }

  @Test
  void aRevertRestoresTheLavaSourceEvenAfterTheBasaltWasMined() {
    var key = new BlockKey("minecraft:the_nether", 0, 32, 0);
    var basalt =
        new TemporaryBlock(
            key, "minecraft:lava[level=0]", "minecraft:basalt[axis=y]", Instant.EPOCH);

    assertThat(RevertRule.decide(basalt, "minecraft:basalt[axis=y]", false))
        .isEqualTo(RevertRule.Action.RESTORE);
    assertThat(RevertRule.decide(basalt, "minecraft:air", true))
        .isEqualTo(RevertRule.Action.RESTORE);
    assertThat(RevertRule.decide(basalt, "minecraft:lava[level=0]", false))
        .isEqualTo(RevertRule.Action.LEAVE);
  }
}
