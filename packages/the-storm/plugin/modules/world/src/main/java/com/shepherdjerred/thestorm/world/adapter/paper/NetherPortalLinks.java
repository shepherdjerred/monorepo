package com.shepherdjerred.thestorm.world.adapter.paper;

import java.util.List;
import java.util.Optional;
import java.util.stream.Stream;
import org.bukkit.Axis;
import org.bukkit.Material;
import org.bukkit.NamespacedKey;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.block.data.Orientable;
import org.bukkit.entity.Entity;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.util.BoundingBox;

/** Survival worlds that have successfully arrived at a particular Nether portal. */
final class NetherPortalLinks {
  private NetherPortalLinks() {}

  static List<String> worlds(Entity entity) {
    return portal(entity)
        .map(block ->
            block
                .getChunk()
                .getPersistentDataContainer()
                .getOrDefault(key(block), PersistentDataType.LIST.strings(), List.of()))
        .orElseGet(List::of);
  }

  static void remember(Entity entity, String world) {
    portal(entity)
        .ifPresent(block -> {
          var data = block.getChunk().getPersistentDataContainer();
          var key = key(block);
          var linked = data.getOrDefault(key, PersistentDataType.LIST.strings(), List.<String>of());
          if (!linked.contains(world)) {
            data.set(
                key,
                PersistentDataType.LIST.strings(),
                Stream.concat(linked.stream(), Stream.of(world)).toList());
          }
        });
  }

  private static NamespacedKey key(Block block) {
    return new NamespacedKey(
        "thestorm", "nether-link/" + block.getX() + "/" + block.getY() + "/" + block.getZ());
  }

  /** The lower corner of the portal touching the traveller, independent of its entry block. */
  private static Optional<Block> portal(Entity entity) {
    var bounds = entity.getBoundingBox();
    var world = entity.getWorld();
    for (int x = floor(bounds.getMinX()); x <= floor(bounds.getMaxX()); x++) {
      for (int z = floor(bounds.getMinZ()); z <= floor(bounds.getMaxZ()); z++) {
        if (!world.isChunkLoaded(x >> 4, z >> 4)) continue;
        var portal = portalInColumn(world, x, z, bounds);
        if (portal.isPresent()) return portal;
      }
    }
    return Optional.empty();
  }

  private static Optional<Block> portalInColumn(World world, int x, int z, BoundingBox bounds) {
    var bottom = Math.max(world.getMinHeight(), floor(bounds.getMinY()));
    var top = Math.min(world.getMaxHeight() - 1, floor(bounds.getMaxY()));
    for (int y = bottom; y <= top; y++) {
      var block = world.getBlockAt(x, y, z);
      if (block.getType() == Material.NETHER_PORTAL) return Optional.of(anchor(block));
    }
    return Optional.empty();
  }

  private static int floor(double coordinate) {
    return (int) Math.floor(coordinate);
  }

  private static Block anchor(Block block) {
    var axis = ((Orientable) block.getBlockData()).getAxis();
    var sideways = axis == Axis.X ? BlockFace.WEST : BlockFace.NORTH;
    return edge(edge(block, BlockFace.DOWN, axis), sideways, axis);
  }

  private static Block edge(Block start, BlockFace direction, Axis axis) {
    var world = start.getWorld();
    var here = start;
    // Portals have at most 21 interior blocks along either axis.
    for (int steps = 0; steps < 20; steps++) {
      var next = here.getRelative(direction);
      if (!loaded(world, next)
          || next.getType() != Material.NETHER_PORTAL
          || ((Orientable) next.getBlockData()).getAxis() != axis) break;
      here = next;
    }
    return here;
  }

  private static boolean loaded(World world, Block block) {
    return block.getY() >= world.getMinHeight()
        && block.getY() < world.getMaxHeight()
        && world.isChunkLoaded(block.getX() >> 4, block.getZ() >> 4);
  }
}
