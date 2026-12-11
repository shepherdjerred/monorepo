package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.spells.adapter.paper.TemporaryBlocksWorldTest.MemoryStore;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.block.data.BlockData;
import org.bukkit.block.data.type.Leaves;
import org.bukkit.entity.Zombie;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

/**
 * Temporary leaves (Yggdrasil): placed never to decay, and reverted on time, at shutdown and after
 * a crash even when the server has since rewritten their distance or a dispenser waterlogged them.
 */
final class FoliageTemporaryBlocksTest {

  private static final Duration TREE = Duration.ofSeconds(30);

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

  private Block air(int x) {
    var block = harness.world.getBlockAt(x, 100, 0);
    block.setType(Material.AIR);
    return block;
  }

  private static BlockData leaves(boolean persistent) {
    return Material.OAK_LEAVES.createBlockData(data -> ((Leaves) data).setPersistent(persistent));
  }

  private void grow(List<Block> where) {
    blocks.placeFoliage(
        where, leaves(true), TREE, new TemporaryBlocks.GuardedPlacement(() -> true, placed -> {}));
  }

  /** What the server does to a placed leaf: rewrites its distance and lets water in. */
  private static void touch(Block leaf) {
    var data = (Leaves) leaf.getBlockData();
    data.setDistance(2);
    data.setWaterlogged(true);
    leaf.setBlockData(data);
  }

  @Test
  void leavesArePlacedNeverToDecayAndComeDownOnTimeAfterTheWorldTouchedThem() {
    var leaf = air(-3);

    grow(List.of(leaf));
    assertThat(leaf.getType()).isEqualTo(Material.OAK_LEAVES);
    assertThat(((Leaves) leaf.getBlockData()).isPersistent()).isTrue();
    assertThat(blocks.holds(leaf)).isTrue();

    touch(leaf);
    harness.clock.advance(TREE);
    blocks.sweep();

    assertThat(leaf.getType()).isEqualTo(Material.AIR);
    assertThat(store.rows).isEmpty();
  }

  @Test
  void leavesComeDownAtShutdownAndAfterACrash() {
    var shutdown = air(-3);
    grow(List.of(shutdown));
    touch(shutdown);
    blocks.revertAll();
    assertThat(shutdown.getType()).isEqualTo(Material.AIR);

    var crashed = air(-5);
    grow(List.of(crashed));
    touch(crashed);
    // kill -9: the next run finds the recorded leaves and reverts them while recovering.
    var restarted = newBlocks();
    restarted.recover(
        () -> {},
        failure -> {
          throw new AssertionError(failure);
        });
    restarted.chunkLoaded(crashed.getChunk());
    assertThat(crashed.getType()).isEqualTo(Material.AIR);
  }

  @Test
  void leavesThatWouldDecayOrSomethingElseAreRefused() {
    var block = air(-3);
    var guard = new TemporaryBlocks.GuardedPlacement(() -> true, placed -> {});

    assertThatThrownBy(() -> blocks.placeFoliage(List.of(block), leaves(false), TREE, guard))
        .isInstanceOf(IllegalArgumentException.class);
    assertThatThrownBy(() ->
            blocks.placeFoliage(List.of(block), Material.OAK_LOG.createBlockData(), TREE, guard))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(block.getType()).isEqualTo(Material.AIR);
  }

  @Test
  void leavesNeverGrowWhereACreatureStands() {
    var feet = air(-3);
    harness.world.spawn(new Location(harness.world, -2.5, 100, 0.5), Zombie.class);

    grow(List.of(feet));

    assertThat(feet.getType()).isEqualTo(Material.AIR);
  }

  @Test
  void anyOtherChangeToALeafIsSomeoneElsesAndStays() {
    var leaf = air(-3);
    grow(List.of(leaf));
    leaf.setType(Material.BIRCH_LEAVES);

    harness.clock.advance(TREE);
    blocks.sweep();

    assertThat(leaf.getType()).isEqualTo(Material.BIRCH_LEAVES);
  }

  @Test
  void onlyRealLeafBlocksPassTheConfigCheck() {
    assertThat(PaperNames.leaves("OAK_LEAVES")).contains(Material.OAK_LEAVES);
    assertThat(PaperNames.leaves("OAK_LOG")).isEmpty();
    assertThat(PaperNames.solid("OAK_LEAVES")).as("never a solid temporary block").isEmpty();
  }
}
