package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.shepherdjerred.thestorm.core.world.HeldBlockReplaceGuard;
import com.shepherdjerred.thestorm.spells.adapter.paper.TemporaryBlocksWorldTest.MemoryStore;
import com.shepherdjerred.thestorm.spells.domain.temporary.Replaceability;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.block.Block;
import org.bukkit.entity.Zombie;
import org.bukkit.event.block.BlockFormEvent;
import org.bukkit.event.block.BlockFromToEvent;
import org.bukkit.event.block.BlockPlaceEvent;
import org.bukkit.inventory.EquipmentSlot;
import org.bukkit.inventory.ItemStack;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

/** Non-solid temporary blocks: allowed where creatures stand, guarded, and always reverted. */
final class PassableTemporaryBlocksTest {

  private static final Duration WEB = Duration.ofSeconds(4);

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

  private void placeWeb(List<Block> where) {
    blocks.placePassable(
        where,
        Material.COBWEB.createBlockData(),
        WEB,
        new TemporaryBlocks.GuardedPlacement(() -> true, ignored -> {}));
  }

  @Test
  void aCobwebMayGrowWhereACreatureStandsAndRevertsWhenDue() {
    var feet = air(-3);
    harness.world.spawn(new Location(harness.world, -2.5, 100, 0.5), Zombie.class);

    assertThat(blocks.eligible(List.of(feet), Replaceability.Mode.OPEN_SPACE)).isEmpty();
    assertThat(blocks.eligiblePassable(List.of(feet), Replaceability.Mode.OPEN_SPACE))
        .containsExactly(feet);

    placeWeb(List.of(feet));
    assertThat(feet.getType()).isEqualTo(Material.COBWEB);
    assertThat(store.pending()).hasSize(1);
    assertThat(blocks.holds(feet)).isTrue();

    harness.clock.advance(WEB);
    blocks.sweep();
    assertThat(feet.getType()).isEqualTo(Material.AIR);
    assertThat(store.rows).isEmpty();
    assertThat(blocks.holds(feet)).isFalse();
  }

  @Test
  void aLightRevertsAtShutdownAndAfterACrash() {
    var shutdown = air(-3);
    blocks.placePassable(
        List.of(shutdown),
        Material.LIGHT.createBlockData(),
        Duration.ofMinutes(1),
        new TemporaryBlocks.GuardedPlacement(() -> true, ignored -> {}));
    assertThat(shutdown.getType()).isEqualTo(Material.LIGHT);
    blocks.revertAll();
    assertThat(shutdown.getType()).isEqualTo(Material.AIR);

    var crashed = air(-5);
    placeWeb(List.of(crashed));
    // kill -9: the next run finds the recorded web and reverts it while recovering.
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
  void onlyAllowlistedNonSolidBlocksArePassable() {
    var block = air(-3);

    assertThatThrownBy(() ->
            blocks.placePassable(
                List.of(block),
                Material.STONE.createBlockData(),
                WEB,
                new TemporaryBlocks.GuardedPlacement(() -> true, ignored -> {})))
        .isInstanceOf(IllegalArgumentException.class);
    assertThat(PaperNames.passable("COBWEB")).contains(Material.COBWEB);
    assertThat(PaperNames.passable("LIGHT")).contains(Material.LIGHT);
    assertThat(PaperNames.passable("STONE")).isEmpty();
    assertThat(PaperNames.passable("WATER")).isEmpty();
    assertThat(store.rows).isEmpty();
  }

  @Test
  void aCastThatNoLongerHoldsPlacesNothing() {
    var block = air(-3);
    var placed = new ArrayList<Boolean>();

    blocks.placePassable(
        List.of(block),
        Material.COBWEB.createBlockData(),
        WEB,
        new TemporaryBlocks.GuardedPlacement(() -> false, placed::add));

    assertThat(placed).containsExactly(false);
    assertThat(block.getType()).isEqualTo(Material.AIR);
    assertThat(store.rows).isEmpty();
  }

  @Test
  void nothingCanReplaceAHeldPassableBlock() {
    var guard = new HeldBlockReplaceGuard(blocks::holds);
    var web = air(-3);
    placeWeb(List.of(web));
    var player = harness.server.addPlayer();

    var built =
        new BlockPlaceEvent(
            web,
            web.getState(),
            web.getRelative(0, -1, 0),
            ItemStack.of(Material.STONE),
            player,
            true,
            EquipmentSlot.HAND);
    guard.onPlace(built);
    var flowed = new BlockFromToEvent(air(-4), web);
    guard.onFlow(flowed);
    var formed = new BlockFormEvent(web, web.getState());
    guard.onForm(formed);
    var elsewhere = new BlockFromToEvent(air(-4), air(-6));
    guard.onFlow(elsewhere);

    assertThat(built.isCancelled()).isTrue();
    assertThat(flowed.isCancelled()).isTrue();
    assertThat(formed.isCancelled()).isTrue();
    assertThat(elsewhere.isCancelled()).isFalse();
  }
}
