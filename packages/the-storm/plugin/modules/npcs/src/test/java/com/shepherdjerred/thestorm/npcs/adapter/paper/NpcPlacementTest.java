package com.shepherdjerred.thestorm.npcs.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.npcs.domain.npc.Mount;
import java.util.HashMap;
import java.util.Map;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.WorldBorder;
import org.bukkit.block.Block;
import org.bukkit.util.BoundingBox;
import org.bukkit.util.VoxelShape;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

final class NpcPlacementTest {
  private record Cell(int x, int y, int z) {}

  private final World world = mock(World.class);
  private final Map<Cell, Block> terrain = new HashMap<>();
  private final Mount foot = new Mount.None();
  private final Location at = new Location(world, 0.5, 64, 0.5);

  @BeforeEach
  void terrain() {
    var border = mock(WorldBorder.class);
    var air = mock(Block.class);
    when(air.getType()).thenReturn(Material.AIR);
    when(world.getWorldBorder()).thenReturn(border);
    when(border.isInside(any(Location.class))).thenReturn(true);
    when(world.getMinHeight()).thenReturn(-64);
    when(world.getMaxHeight()).thenReturn(320);
    when(world.isChunkLoaded(anyInt(), anyInt())).thenReturn(true);
    when(world.getBlockAt(anyInt(), anyInt(), anyInt()))
        .thenAnswer(call ->
            terrain.getOrDefault(
                new Cell(call.getArgument(0), call.getArgument(1), call.getArgument(2)), air));
  }

  @Test
  void requiresSolidSupportAndSpaceAtFeetAndHead() {
    assertThat(NpcPlacement.problem(at, foot)).contains(NpcPlacement.Problem.UNSUPPORTED);
    solid(0, 63, 0, Material.STONE);
    assertThat(NpcPlacement.problem(at, foot)).isEmpty();

    solid(0, 65, 0, Material.STONE);
    assertThat(NpcPlacement.problem(at, foot)).contains(NpcPlacement.Problem.OBSTRUCTED);
    terrain.remove(new Cell(0, 65, 0));
    solid(0, 64, 0, Material.STONE);
    assertThat(NpcPlacement.problem(at, foot)).contains(NpcPlacement.Problem.OBSTRUCTED);
  }

  @Test
  void recognizesExactSlabHeightAndRejectsHazardousSupport() {
    block(new Cell(0, 63, 0), Material.STONE_SLAB, new BoundingBox(0, 0, 0, 1, 0.5, 1));
    assertThat(NpcPlacement.problem(at.clone().subtract(0, 0.5, 0), foot)).isEmpty();
    assertThat(NpcPlacement.problem(at, foot)).contains(NpcPlacement.Problem.UNSUPPORTED);

    solid(0, 63, 0, Material.MAGMA_BLOCK);
    assertThat(NpcPlacement.problem(at, foot)).contains(NpcPlacement.Problem.HAZARDOUS);
  }

  @Test
  void supportsFarmlandAtItsActualSurfaceHeight() {
    block(new Cell(0, 63, 0), Material.FARMLAND, new BoundingBox(0, 0, 0, 1, 0.9375, 1));
    assertThat(NpcPlacement.problem(at.clone().subtract(0, 0.0625, 0), foot)).isEmpty();
  }

  @Test
  void mountedHorseRequiresWiderAndTallerClearance() {
    var horse =
        new Mount.Horse(Mount.Horse.Color.BLACK, Mount.Horse.Style.NONE, Mount.Horse.Armor.NONE);
    solid(0, 63, 0, Material.STONE);
    assertThat(NpcPlacement.problem(at, horse)).isEmpty();

    solid(1, 65, 0, Material.STONE);
    assertThat(NpcPlacement.problem(at, foot)).isEmpty();
    assertThat(NpcPlacement.problem(at, horse)).contains(NpcPlacement.Problem.OBSTRUCTED);
    terrain.remove(new Cell(1, 65, 0));
    solid(0, 66, 0, Material.STONE);
    assertThat(NpcPlacement.problem(at, horse)).contains(NpcPlacement.Problem.OBSTRUCTED);
  }

  @Test
  void finalStepRequiresClearanceBetweenTwoValidEndpoints() {
    var start = new Location(world, 0.35, 64, 0.5);
    var end = new Location(world, 1.75, 64, 0.5);
    solid(0, 63, 0, Material.STONE);
    solid(1, 63, 0, Material.STONE);
    assertThat(NpcPlacement.clearFinalStep(start, end, foot)).isTrue();

    block(new Cell(0, 64, 0), Material.GLASS_PANE, new BoundingBox(0.75, 0, 0, 0.85, 1, 1));
    assertThat(NpcPlacement.problem(start, foot)).isEmpty();
    assertThat(NpcPlacement.problem(end, foot)).isEmpty();
    assertThat(NpcPlacement.clearFinalStep(start, end, foot)).isFalse();
  }

  @Test
  void finalStepRequiresGroundForTheWholeSegment() {
    var start = new Location(world, 0.85, 64, 0.5);
    var end = new Location(world, 2.2, 64, 0.5);
    solid(0, 63, 0, Material.STONE);
    solid(2, 63, 0, Material.STONE);
    assertThat(NpcPlacement.problem(start, foot)).isEmpty();
    assertThat(NpcPlacement.problem(end, foot)).isEmpty();
    assertThat(NpcPlacement.clearFinalStep(start, end, foot)).isFalse();
  }

  @Test
  void boatNeedsAnOpenWaterSurface() {
    var boat = new Mount.Boat(Mount.Boat.Wood.OAK);
    var berth = at.clone().add(0, 0.5, 0);
    assertThat(NpcPlacement.problem(berth, boat)).contains(NpcPlacement.Problem.NO_WATERLINE);
    block(new Cell(0, 64, 0), Material.WATER, new BoundingBox());
    assertThat(NpcPlacement.problem(berth, boat)).isEmpty();
    assertThat(NpcPlacement.problem(berth, foot)).contains(NpcPlacement.Problem.HAZARDOUS);
    block(new Cell(0, 65, 0), Material.WATER, new BoundingBox());
    assertThat(NpcPlacement.problem(berth, boat)).contains(NpcPlacement.Problem.HAZARDOUS);
  }

  @Test
  void checksWorldHeightAndDoesNotReadAnUnloadedFootprint() {
    assertThat(NpcPlacement.problem(at.clone().add(0, 256, 0), foot))
        .contains(NpcPlacement.Problem.OUTSIDE_WORLD);
    when(world.isChunkLoaded(-1, 0)).thenReturn(false);
    assertThat(NpcPlacement.problem(at.clone().subtract(0.4, 0, 0), foot))
        .contains(NpcPlacement.Problem.UNLOADED);
  }

  private void solid(int x, int y, int z, Material material) {
    block(new Cell(x, y, z), material, new BoundingBox(0, 0, 0, 1, 1, 1));
  }

  private void block(Cell cell, Material material, BoundingBox box) {
    var block = mock(Block.class);
    var shape = mock(VoxelShape.class);
    when(block.getX()).thenReturn(cell.x());
    when(block.getY()).thenReturn(cell.y());
    when(block.getZ()).thenReturn(cell.z());
    when(block.getType()).thenReturn(material);
    when(block.isLiquid()).thenReturn(material == Material.WATER);
    when(block.getCollisionShape()).thenReturn(shape);
    when(shape.overlaps(any(BoundingBox.class)))
        .thenAnswer(call -> box.overlaps(call.getArgument(0)));
    terrain.put(cell, block);
  }
}
