package com.shepherdjerred.thestorm.spells.domain.temporary;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.spells.domain.geometry.BlockPos;
import java.time.Duration;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;

/** Passable temporary blocks, the air-only mode lights use, and following lights. */
final class PassableBlocksTest {

  private static final Instant NOW = Instant.parse("2026-12-10T12:00:00Z");
  private static final UUID OWNER = UUID.fromString("00000000-0000-4000-8000-000000000001");
  private static final String WORLD = "minecraft:overworld";
  private static final Duration SWEEP = Duration.ofMillis(250);

  @Test
  void onlyInertNonSolidBlocksArePassable() {
    assertThat(PassableBlocks.allows("LIGHT")).isTrue();
    assertThat(PassableBlocks.allows("COBWEB")).isTrue();
    assertThat(PassableBlocks.allows("POWDER_SNOW")).isTrue();
    assertThat(PassableBlocks.allows("WATER")).isFalse();
    assertThat(PassableBlocks.allows("FIRE")).isFalse();
    assertThat(PassableBlocks.allows("CHEST")).isFalse();
  }

  @Test
  void lightsReplaceOnlyEmptyAir() {
    assertThat(Replaceability.canReplace(BlockFacts.air(), Replaceability.Mode.AIR)).isTrue();
    assertThat(
            Replaceability.canReplace(
                new BlockFacts(BlockFacts.Kind.SOFT, false, false), Replaceability.Mode.AIR))
        .isFalse();
    assertThat(
            Replaceability.canReplace(
                new BlockFacts(BlockFacts.Kind.WATER_SOURCE, false, false),
                Replaceability.Mode.AIR))
        .isFalse();
    assertThat(
            Replaceability.canReplace(
                new BlockFacts(BlockFacts.Kind.AIR, true, false), Replaceability.Mode.AIR))
        .isFalse();
  }

  @Test
  void aWispRelightsOnlyAfterItsOwnerMovesOrItsLightFades() {
    var wisps = new Wisps();
    wisps.start(OWNER, NOW.plusSeconds(180), 4, Duration.ofSeconds(6));
    var start = new BlockPos(0, 65, 0);

    assertThat(wisps.due(OWNER, spot(start), NOW, SWEEP)).isTrue();
    wisps.lit(OWNER, spot(start), NOW);
    var later = NOW.plusSeconds(1);
    assertThat(wisps.due(OWNER, spot(start.offset(3, 0, 0)), later, SWEEP)).isFalse();
    assertThat(wisps.due(OWNER, spot(start.offset(4, 0, 0)), later, SWEEP)).isTrue();
    assertThat(wisps.due(OWNER, new Wisps.Spot("minecraft:the_nether", start), later, SWEEP))
        .isTrue();
    assertThat(wisps.due(OWNER, spot(start), NOW.plusMillis(5_800), SWEEP)).isTrue();
  }

  private static Wisps.Spot spot(BlockPos pos) {
    return new Wisps.Spot(WORLD, pos);
  }

  @Test
  void aWispStopsFollowingWhenItsTimeIsUpOrItsOwnerLeaves() {
    var wisps = new Wisps();
    wisps.start(OWNER, NOW.plusSeconds(180), 4, Duration.ofSeconds(6));

    assertThat(wisps.active(NOW)).containsExactly(OWNER);
    assertThat(wisps.active(NOW.plusSeconds(180))).isEmpty();
    assertThat(wisps.due(OWNER, spot(new BlockPos(0, 0, 0)), NOW, SWEEP)).isFalse();

    wisps.start(OWNER, NOW.plusSeconds(180), 4, Duration.ofSeconds(6));
    wisps.stop(OWNER);
    assertThat(wisps.active(NOW)).isEmpty();
    assertThat(wisps.linger(OWNER)).isEmpty();
  }
}
