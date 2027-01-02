package com.shepherdjerred.thestorm.essentials.adapter.paper;

import com.shepherdjerred.thestorm.essentials.domain.place.SafeSpots;
import com.shepherdjerred.thestorm.essentials.domain.place.SafeSpots.BlockPos;
import com.shepherdjerred.thestorm.essentials.domain.place.SafeSpots.Ground;
import com.shepherdjerred.thestorm.essentials.domain.place.SafeSpots.HeightRange;
import java.util.EnumSet;
import java.util.Optional;
import java.util.Set;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;

/**
 * {@link SafeSpots} over a loaded Paper world. Reads blocks, so the chunk must be loaded and the
 * caller must be on the main thread.
 */
final class SafeLocations {

  private static final Set<Material> HAZARDS =
      EnumSet.of(
          Material.LAVA,
          Material.FIRE,
          Material.SOUL_FIRE,
          Material.CAMPFIRE,
          Material.SOUL_CAMPFIRE,
          Material.MAGMA_BLOCK,
          Material.CACTUS,
          Material.SWEET_BERRY_BUSH,
          Material.POWDER_SNOW,
          Material.WITHER_ROSE,
          Material.POINTED_DRIPSTONE,
          Material.COBWEB,
          Material.NETHER_PORTAL,
          Material.END_PORTAL,
          Material.END_GATEWAY);

  /** Feet y of a player standing on top of the vanilla Nether bedrock roof (y = 127). */
  private static final int NETHER_ROOF_Y = 128;

  private SafeLocations() {}

  /** What {@code material} means for a player standing in or on it. */
  static Ground ground(Material material) {
    if (HAZARDS.contains(material)) {
      return Ground.HAZARD;
    }
    return material.isSolid() ? Ground.FLOOR : Ground.OPEN;
  }

  /** Whether a player can stand with their feet in {@code feet}'s block. */
  static boolean isSafe(Location feet) {
    var world = feet.getWorld();
    var at = BlockPos.of(Positions.of(feet));
    return SafeSpots.isSafe(view(world, at), range(world, at), at);
  }

  /**
   * {@code target} moved to the nearest safe standing position in 3D, staying on the destination's
   * side of the Nether bedrock roof while keeping its facing.
   */
  static Optional<Location> nearestSafe(Location target) {
    return nearestSafe(target, ignored -> true);
  }

  static Optional<Location> nearestSafe(
      Location target, java.util.function.Predicate<Location> permitted) {
    var world = target.getWorld();
    var at = BlockPos.of(Positions.of(target));
    var terrain = view(world, at);
    SafeSpots.BlockView allowed =
        (x, y, z) -> {
          var ground = terrain.at(x, y, z);
          if (ground == Ground.FLOOR
              && !permitted.test(new Location(world, x + 0.5, y + 1, z + 0.5)))
            return Ground.HAZARD;
          return ground;
        };
    return SafeSpots.find(allowed, range(world, at), at)
        .map(spot -> {
          var safe = target.clone();
          if (spot.x() != target.getBlockX()) safe.setX(spot.x() + 0.5);
          if (spot.z() != target.getBlockZ()) safe.setZ(spot.z() + 0.5);
          safe.setY(spot.y());
          return safe;
        })
        .filter(permitted);
  }

  /** Whether the chunk holding {@code location} is loaded, so its blocks can be read at once. */
  static boolean isLoaded(Location location) {
    return location.getWorld().isChunkLoaded(location.getBlockX() >> 4, location.getBlockZ() >> 4);
  }

  private static SafeSpots.BlockView view(World world, BlockPos origin) {
    return (x, y, z) -> {
      var originalChunk = x >> 4 == origin.x() >> 4 && z >> 4 == origin.z() >> 4;
      return originalChunk || world.isChunkLoaded(x >> 4, z >> 4)
          ? ground(world.getBlockAt(x, y, z).getType())
          : Ground.HAZARD;
    };
  }

  private static HeightRange range(World world, BlockPos origin) {
    var min = world.getMinHeight();
    var max = world.getMaxHeight();
    if (world.getEnvironment() == World.Environment.NETHER
        && NETHER_ROOF_Y > min
        && NETHER_ROOF_Y < max) {
      return origin.y() < NETHER_ROOF_Y
          ? new HeightRange(min, NETHER_ROOF_Y)
          : new HeightRange(NETHER_ROOF_Y - 1, max);
    }
    return new HeightRange(min, max);
  }
}
