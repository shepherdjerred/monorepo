package com.shepherdjerred.thestorm.seasonal.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.seasonal.adapter.paper.SeasonalWorldOverlay.BlockChange;
import com.shepherdjerred.thestorm.seasonal.adapter.paper.SeasonalWorldOverlay.BlockPos;
import java.util.ArrayList;
import java.util.List;
import org.bukkit.Chunk;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.block.data.BlockDataMock;

final class SeasonalWorldOverlayTest {

  @Test
  void expandedPlanSamplesOnlyNewColumnsBeforeChangingTheBiome() {
    var before = "minecraft:forest,minecraft:taiga";
    var sampled = new ArrayList<Integer>();
    var saved =
        SeasonalWorldOverlay.extendBackup(
            before,
            4,
            index -> {
              sampled.add(index);
              return index == 2 ? "minecraft:river" : "minecraft:beach";
            });
    assertThat(sampled).containsExactly(2, 3);
    assertThat(saved).isEqualTo("minecraft:forest,minecraft:taiga,minecraft:river,minecraft:beach");
    assertThat(SeasonalWorldOverlay.extendBackup(saved, 4, _ -> "minecraft:snowy_taiga"))
        .isEqualTo(saved);
    assertThat(SeasonalWorldOverlay.biomeBackup(saved, 4, true))
        .containsExactly(
            "minecraft:forest", "minecraft:taiga", "minecraft:river", "minecraft:beach");
  }

  @Test
  void lateThawOnlyRestoresTheColumnsTheOlderMarkerActuallyChanged() {
    assertThat(SeasonalWorldOverlay.biomeBackup("minecraft:river", 3, false))
        .containsExactly("minecraft:river");
    assertThat(SeasonalWorldOverlay.biomeBackup(null, 3, false)).isEmpty();
    assertThat(SeasonalWorldOverlay.extendBackup(null, 1, _ -> "minecraft:meadow"))
        .isEqualTo("minecraft:meadow");
  }

  @Test
  void invalidBackupsFailBeforeAnySamplingOrThaw() {
    for (String raw : List.of("", "minecraft:river,", "minecraft:river,minecraft:plains")) {
      assertThatThrownBy(() -> SeasonalWorldOverlay.extendBackup(raw, 1, _ -> "minecraft:meadow"))
          .isInstanceOf(IllegalStateException.class);
    }
    assertThatThrownBy(() -> SeasonalWorldOverlay.biomeBackup("minecraft:forest", 2, true))
        .isInstanceOf(IllegalStateException.class);
    assertThatThrownBy(() -> SeasonalWorldOverlay.biomeBackup(null, 2, true))
        .isInstanceOf(IllegalStateException.class);
  }

  @Nested
  final class WinterEdits {
    private static final String WINTER = "spawn-winter-snow";
    private Chunk chunk;

    @BeforeEach
    void start() {
      chunk = MockBukkit.mock().addSimpleWorld("world").getChunkAt(0, 0);
    }

    @AfterEach
    void stop() {
      MockBukkit.unmock();
    }

    @Test
    void rebuiltBlocksSurviveApplyAndThawButFestivePropsStillReplaceTheirTarget() {
      var pos = new BlockPos(2, 80, 3);
      var block = chunk.getBlock(2, 80, 3);
      block.setType(Material.BLUE_CONCRETE);
      var edits =
          List.of(new BlockChange(pos, Material.AIR.createBlockData(), snowOn(Material.OAK_LOG)));
      SeasonalWorldOverlay.applyBlocks(chunk, edits, true, WINTER);
      assertThat(block.getType()).isEqualTo(Material.BLUE_CONCRETE);
      SeasonalWorldOverlay.applyBlocks(chunk, edits, false, WINTER);
      assertThat(block.getType()).isEqualTo(Material.BLUE_CONCRETE);
      SeasonalWorldOverlay.applyBlocks(chunk, edits, true, "spawn-winter-festive");
      assertThat(block.getType()).isEqualTo(Material.SNOW);
    }

    @Test
    void roofSnowNeedsSupportAndRestoresOnlyItsOwnBlock() {
      var roof = chunk.getBlock(2, 80, 3);
      var top = chunk.getBlock(2, 81, 3);
      var edits =
          List.of(
              new BlockChange(
                  new BlockPos(2, 81, 3),
                  Material.AIR.createBlockData(),
                  snowOn(Material.SPRUCE_LOG)));
      SeasonalWorldOverlay.applyBlocks(chunk, edits, true, WINTER);
      assertThat(top.getType()).isEqualTo(Material.AIR);
      roof.setType(Material.SPRUCE_LOG);
      SeasonalWorldOverlay.applyBlocks(chunk, edits, true, WINTER);
      assertThat(top.getType()).isEqualTo(Material.SNOW);
      SeasonalWorldOverlay.applyBlocks(chunk, edits, false, WINTER);
      assertThat(top.getType()).isEqualTo(Material.AIR);
      assertThat(roof.getType()).isEqualTo(Material.SPRUCE_LOG);
    }

    @Test
    void farmlandBecomesAValidSnowSupportBeforeItsCropIsCovered() {
      var soil = chunk.getBlock(2, 80, 3);
      var crop = chunk.getBlock(2, 81, 3);
      soil.setType(Material.FARMLAND);
      crop.setType(Material.WHEAT);
      var edits = new ArrayList<BlockChange>();
      edits.add(
          new BlockChange(
              new BlockPos(2, 81, 3), crop.getBlockData(), snowOn(Material.GRASS_BLOCK)));
      edits.add(
          new BlockChange(
              new BlockPos(2, 80, 3), soil.getBlockData(), Material.GRASS_BLOCK.createBlockData()));
      edits.sort(BlockChange.BOTTOM_UP);
      SeasonalWorldOverlay.applyBlocks(chunk, edits, true, WINTER);
      assertThat(soil.getType()).isEqualTo(Material.GRASS_BLOCK);
      assertThat(crop.getType()).isEqualTo(Material.SNOW);
    }

    // MockBukkit has no BlockData.isSupported implementation, so exercise the Paper
    // support call against the real block below the target in the mock world.
    private static BlockDataMock snowOn(Material support) {
      return new BlockDataMock(Material.SNOW) {
        @Override
        public boolean isSupported(Block block) {
          return block.getRelative(BlockFace.DOWN).getType() == support;
        }
      };
    }
  }
}
