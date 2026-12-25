package com.shepherdjerred.thestorm.arena.adapter.paper;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyDouble;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.arena.domain.geometry.BlockPos;
import com.shepherdjerred.thestorm.arena.testing.Samples;
import java.util.List;
import org.bukkit.Location;
import org.bukkit.Particle;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.Container;
import org.bukkit.inventory.Inventory;
import org.junit.jupiter.api.Test;

final class LootChestsTest {

  private final World world = mock(World.class);
  private final Inventory full = mock(Inventory.class);
  private final LootChests chests =
      new LootChests(
          world,
          List.of(new BlockPos(1, 60, 1), new BlockPos(40, 60, 1)),
          Samples.loot(),
          mock(ItemFactory.class));

  LootChestsTest() {
    var looted = mock(Inventory.class);
    when(looted.isEmpty()).thenReturn(true);
    chest(1, full);
    chest(40, looted);
  }

  @Test
  void onlyChestsThatStillHoldLootSparkle() {
    when(world.isChunkLoaded(anyInt(), anyInt())).thenReturn(true);

    chests.sparkle();
    verifySparkles(1);

    when(full.isEmpty()).thenReturn(true);
    chests.sparkle();
    verifySparkles(1);
  }

  @Test
  void aSleepingArenaIsLeftUnloaded() {
    chests.sparkle();

    verify(world, never()).getBlockAt(anyInt(), anyInt(), anyInt());
  }

  private void verifySparkles(int count) {
    verify(world, times(count))
        .spawnParticle(
            eq(Particle.HAPPY_VILLAGER),
            any(Location.class),
            anyInt(),
            anyDouble(),
            anyDouble(),
            anyDouble(),
            anyDouble());
  }

  private void chest(int x, Inventory inventory) {
    var block = mock(Block.class);
    var container = mock(Container.class);
    when(world.getBlockAt(x, 60, 1)).thenReturn(block);
    when(block.getState()).thenReturn(container);
    when(block.getLocation()).thenReturn(new Location(world, x, 60, 1));
    when(container.getInventory()).thenReturn(inventory);
  }
}
