package com.shepherdjerred.thestorm.npcs.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.npcs.adapter.paper.ProfessionRecovery.Edit;
import com.shepherdjerred.thestorm.npcs.adapter.paper.ProfessionSites.Cell;
import java.util.List;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.Chunk;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.Server;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.data.Ageable;
import org.bukkit.block.data.BlockData;
import org.bukkit.entity.Player;
import org.bukkit.event.world.ChunkLoadEvent;
import org.bukkit.event.world.ChunkUnloadEvent;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.persistence.PersistentDataContainerMock;

final class ProfessionRecoveryTest {

  private static final long DAWN = 24_000;

  private final Server server = mock(Server.class);
  private final World world = mock(World.class);
  private final Location location = new Location(world, -17, 64, 14);
  private final Chunk chunk = mock(Chunk.class);
  private final Block block = mock(Block.class);
  private final Protection protection = mock(Protection.class);
  private final ComponentLogger logger = mock(ComponentLogger.class);
  private final BlockData air = mock(BlockData.class);
  private final Ageable wheat = mock(Ageable.class);
  private final ProfessionRecovery recovery = new ProfessionRecovery(server, protection, logger);
  private final Edit edit = new Edit(new Cell(-17, 64, 14), wheat, air);

  @BeforeEach
  void setUp() {
    var store = new PersistentDataContainerMock();
    when(chunk.getPersistentDataContainer()).thenReturn(store);
    when(chunk.getWorld()).thenReturn(world);
    when(chunk.isLoaded()).thenReturn(true);
    when(chunk.getX()).thenReturn(-2);
    when(chunk.getBlock(15, 64, 14)).thenReturn(block);
    when(world.getKey()).thenReturn(NamespacedKey.minecraft("overworld"));
    when(world.getMaxHeight()).thenReturn(320);
    when(block.getWorld()).thenReturn(world);
    when(block.getLocation()).thenReturn(location);
    when(block.getBlockData()).thenReturn(air);
    when(block.canPlace(wheat)).thenReturn(true);
    when(protection.mayWorkSpawnResource(location)).thenReturn(true);
    when(world.getNearbyEntities(any(), any())).thenReturn(List.of());
    when(air.getMaterial()).thenReturn(Material.AIR);
    when(air.getAsString()).thenReturn("minecraft:air");
    when(wheat.getMaterial()).thenReturn(Material.WHEAT);
    when(wheat.getAge()).thenReturn(7);
    when(wheat.getMaximumAge()).thenReturn(7);
    when(wheat.getAsString()).thenReturn("minecraft:wheat[age=7]");
    when(server.createBlockData("minecraft:air")).thenReturn(air);
    when(server.createBlockData("minecraft:wheat[age=7]")).thenReturn(wheat);
  }

  @Test
  void catchesUpAtDawnAfterChunkLoadAndRetainsTheWorkedDay() {
    recovery.record(chunk, "hale", 0, List.of(edit));
    when(world.getFullTime()).thenReturn(DAWN - 1);
    recovery.tick(false);
    verify(block, never()).setBlockData(wheat, false);
    recovery.onChunkUnload(new ChunkUnloadEvent(chunk));
    when(world.getFullTime()).thenReturn(DAWN + 1);

    var restarted = new ProfessionRecovery(server, protection, logger);
    restarted.onChunkLoad(new ChunkLoadEvent(chunk, false));
    restarted.tick(false);

    verify(block).setBlockData(wheat, false);
    assertThat(restarted.outstanding(chunk, "hale")).isFalse();
    assertThat(restarted.lastWorked(chunk, "hale")).isZero();
  }

  @Test
  void disablingWorkRestoresWhenTheCellIsFreeEvenBeforeDawn() {
    recovery.record(chunk, "hale", 0, List.of(edit));
    when(world.getNearbyEntities(any(), any()))
        .thenReturn(List.of(mock(Player.class)))
        .thenReturn(List.of());

    recovery.tick(true);
    verify(block, never()).setBlockData(wheat, false);
    assertThat(recovery.outstanding(chunk, "hale")).isTrue();

    recovery.tick(true);
    verify(block).setBlockData(wheat, false);
    assertThat(recovery.outstanding(chunk, "hale")).isFalse();
  }

  @Test
  void keepsUnexpectedEditsAndDefersNewlyProtectedCells() {
    recovery.record(chunk, "hale", 0, List.of(edit));
    when(world.getFullTime()).thenReturn(DAWN);
    when(protection.mayWorkSpawnResource(location)).thenReturn(false);
    recovery.tick(false);
    verify(block, never()).setBlockData(wheat, false);
    assertThat(recovery.outstanding(chunk, "hale")).isTrue();

    when(block.getBlockData()).thenReturn(mock(BlockData.class));
    recovery.tick(false);

    verify(block, never()).setBlockData(wheat, false);
    assertThat(recovery.outstanding(chunk, "hale")).isFalse();
  }
}
