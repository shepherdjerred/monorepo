package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.spells.adapter.paper.TemporaryBlocksWorldTest.MemoryStore;
import com.shepherdjerred.thestorm.spells.domain.temporary.Replaceability;
import com.shepherdjerred.thestorm.spells.domain.temporary.TemporaryBlock;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.data.Levelled;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

/** Emberwalk's basalt: only still lava cools, and every way a revert happens restores the lava. */
final class LavaTemporaryBlocksTest {

  private final Harness harness = new Harness();
  private final MemoryStore store = new MemoryStore();
  private final TemporaryBlocks blocks = newBlocks();

  private TemporaryBlocks newBlocks() {
    return new TemporaryBlocks(
            store,
            new TemporaryBlocks.Dependencies(
                harness.server, harness.clock, harness.async, harness.protection, harness.changes))
        .withLoader((world, key) ->
            CompletableFuture.completedFuture(world.getBlockAt(key.x(), key.y(), key.z())));
  }

  @AfterEach
  void tearDown() {
    harness.close();
  }

  private Block lava(int x, int level) {
    var block = harness.world.getBlockAt(-20 + x, 40, 0);
    block.setType(Material.LAVA);
    if (block.getBlockData() instanceof Levelled liquid) {
      liquid.setLevel(level);
      block.setBlockData(liquid);
    }
    return block;
  }

  private static boolean stillLava(Block block) {
    return block.getType() == Material.LAVA
        && block.getBlockData() instanceof Levelled liquid
        && liquid.getLevel() == 0;
  }

  private void cool(List<Block> lava, int seconds) {
    blocks.place(lava, Material.BASALT.createBlockData(), Duration.ofSeconds(seconds));
  }

  @Test
  void onlyStillLavaCools() {
    var still = lava(0, 0);
    var flowing = lava(2, 3);
    var air = harness.world.getBlockAt(-16, 40, 0);
    air.setType(Material.AIR);

    assertThat(blocks.eligible(List.of(still, flowing, air), Replaceability.Mode.LAVA))
        .containsExactly(still);
    assertThat(blocks.eligible(List.of(still), Replaceability.Mode.OPEN_SPACE)).isEmpty();
    assertThat(blocks.eligible(List.of(still), Replaceability.Mode.WATER)).isEmpty();
  }

  @Test
  void basaltMeltsBackIntoTheSameLavaSourceWhenDue() {
    var source = lava(0, 0);
    cool(List.of(source), 10);
    assertThat(source.getType()).isEqualTo(Material.BASALT);

    harness.clock.advance(Duration.ofSeconds(10));
    blocks.sweep();

    assertThat(stillLava(source)).isTrue();
    assertThat(store.rows).isEmpty();
  }

  @Test
  void aCleanShutdownMeltsEveryBasalt() {
    var lake = List.of(lava(0, 0), lava(1, 0), lava(2, 0));
    cool(lake, 120);

    blocks.revertAll();

    assertThat(lake).allMatch(LavaTemporaryBlocksTest::stillLava);
  }

  @Test
  void basaltLeftByACrashMeltsBackIntoLavaAtStartup() {
    var source = lava(0, 0);
    cool(List.of(source), 120);
    var recorded = store.rows.values().stream().map(MemoryStore.Row::block).toList();
    assertThat(recorded)
        .extracting(TemporaryBlock::original)
        .allMatch(original -> original.startsWith("minecraft:lava"));

    // kill -9: the next run finds the basalt and its recovery row.
    newBlocks()
        .recover(
            () -> {},
            failure -> {
              throw new AssertionError(failure);
            });

    assertThat(stillLava(source)).isTrue();
    assertThat(store.rows).isEmpty();
  }
}
