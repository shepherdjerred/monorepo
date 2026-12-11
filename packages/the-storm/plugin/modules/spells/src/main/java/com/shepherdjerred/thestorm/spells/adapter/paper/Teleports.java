package com.shepherdjerred.thestorm.spells.adapter.paper;

import com.shepherdjerred.thestorm.core.protection.ProtectedAction;
import com.shepherdjerred.thestorm.core.result.Result;
import com.shepherdjerred.thestorm.spells.adapter.paper.spell.CastProblem;
import com.shepherdjerred.thestorm.spells.domain.Refusal;
import com.shepherdjerred.thestorm.spells.domain.geometry.BlockPos;
import com.shepherdjerred.thestorm.spells.domain.geometry.BlockProbe;
import com.shepherdjerred.thestorm.spells.domain.geometry.Footing;
import com.shepherdjerred.thestorm.spells.domain.geometry.SafeSpots;
import java.util.EnumSet;
import java.util.Set;
import java.util.function.Predicate;
import org.bukkit.Bukkit;
import org.bukkit.FluidCollisionMode;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Tag;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.util.BoundingBox;

/**
 * Safe teleports. A spell teleports its caster only to a safe spot (solid ground, open room for
 * feet and head, nothing that burns, cuts or drowns) inside land where the caster may {@link
 * ProtectedAction#TELEPORT_INTO}.
 */
public final class Teleports {

  private static final Set<Material> HAZARDS =
      EnumSet.of(
          Material.LAVA,
          Material.MAGMA_BLOCK,
          Material.CACTUS,
          Material.SWEET_BERRY_BUSH,
          Material.WITHER_ROSE,
          Material.POWDER_SNOW,
          Material.POINTED_DRIPSTONE,
          Material.COBWEB);

  /** Where a traced path aims on a standing player: about their chest. */
  private static final double BODY_HEIGHT = 1.0;

  private static final double MIN_TRACE = 1.0e-3;

  private final Guard guard;

  public Teleports(Guard guard) {
    this.guard = guard;
  }

  /** How {@code world}'s blocks look to someone arriving. */
  public static BlockProbe probe(World world) {
    return pos -> footing(world, pos);
  }

  private static Footing footing(World world, BlockPos pos) {
    if (pos.y() < world.getMinHeight() || pos.y() >= world.getMaxHeight()) {
      return Footing.HAZARD;
    }
    if (!world.isChunkLoaded(pos.x() >> 4, pos.z() >> 4)) {
      return Footing.HAZARD;
    }
    var block = world.getBlockAt(pos.x(), pos.y(), pos.z());
    if (hazardous(block)) {
      return Footing.HAZARD;
    }
    if (block.isPassable()) {
      return Footing.OPEN;
    }
    return block.isSolid() ? Footing.SOLID : Footing.HAZARD;
  }

  private static boolean hazardous(Block block) {
    var type = block.getType();
    return HAZARDS.contains(type)
        || Tag.FIRE.isTagged(type)
        || Tag.CAMPFIRES.isTagged(type)
        || block.isLiquid();
  }

  /** Starts asynchronous loads for the chunks a safe-spot search can inspect. */
  public boolean loadArea(Location wanted, int radius) {
    var world = wanted.getWorld();
    var ready = true;
    for (var x = (wanted.getBlockX() - radius) >> 4; x <= (wanted.getBlockX() + radius) >> 4; x++) {
      for (var z = (wanted.getBlockZ() - radius) >> 4;
          z <= (wanted.getBlockZ() + radius) >> 4;
          z++) {
        if (!world.isChunkLoaded(x, z)) {
          ready = false;
          var chunkX = x;
          var chunkZ = z;
          var _ =
              world
                  .getChunkAtAsync(x, z, true)
                  .whenComplete((chunk, failure) -> {
                    if (failure != null) {
                      Bukkit.getLogger()
                          .warning(
                              "Could not load Recall destination chunk "
                                  + chunkX
                                  + ", "
                                  + chunkZ
                                  + ": "
                                  + failure.getMessage());
                    }
                  });
        }
      }
    }
    return ready;
  }

  /**
   * Where {@code caster} arrives when aiming for {@code wanted}: the nearest safe spot within
   * {@code radius}, facing the way {@code wanted} faces, if the caster may enter that land.
   */
  public Result<Location, CastProblem> arrival(Player caster, Location wanted, int radius) {
    return arrival(caster, wanted, radius, spot -> true);
  }

  /**
   * Finds an arrival that fits this traveller's body, in land its entrant may enter. The entrant is
   * the traveller for a player and the owner for a pet.
   */
  public Result<Location, CastProblem> sizedArrival(
      Player entrant, LivingEntity traveller, Location wanted, int radius) {
    return arrival(entrant, wanted, radius, spot -> canArrive(entrant, traveller, spot));
  }

  /** Checks a particular destination again before moving its traveller. */
  public boolean canArrive(Player entrant, LivingEntity traveller, Location spot) {
    var world = spot.getWorld();
    var feet = new BlockPos(spot.getBlockX(), spot.getBlockY(), spot.getBlockZ());
    if (!SafeSpots.isSafe(probe(world), feet)
        || guard.denial(entrant, ProtectedAction.TELEPORT_INTO, spot).isPresent()) {
      return false;
    }
    var body =
        traveller
            .getBoundingBox()
            .shift(spot.toVector().subtract(traveller.getLocation().toVector()));
    return clearBody(world, body)
        && world
            .getNearbyEntities(
                body, other -> other instanceof LivingEntity && !other.equals(traveller))
            .isEmpty();
  }

  /** True when the whole body misses terrain collision shapes and hazardous cells in this world. */
  public static boolean clearBody(World world, BoundingBox body) {
    var minX = Location.locToBlock(body.getMinX());
    var minZ = Location.locToBlock(body.getMinZ());
    var maxX = Location.locToBlock(Math.nextDown(body.getMaxX()));
    var maxZ = Location.locToBlock(Math.nextDown(body.getMaxZ()));
    if (body.getMinY() < world.getMinHeight() || body.getMaxY() > world.getMaxHeight()) {
      return false;
    }
    for (var x = minX; x <= maxX; x++) {
      for (var z = minZ; z <= maxZ; z++) {
        if (!world.isChunkLoaded(x >> 4, z >> 4) || columnBlocked(world, body, x, z)) {
          return false;
        }
      }
    }
    return true;
  }

  private static boolean columnBlocked(World world, BoundingBox body, int x, int z) {
    var minY = Location.locToBlock(body.getMinY());
    var maxY = Location.locToBlock(Math.nextDown(body.getMaxY()));
    // A fence or wall can reach into the body from the cell below its feet.
    for (var y = Math.max(world.getMinHeight(), minY - 1); y <= maxY; y++) {
      var block = world.getBlockAt(x, y, z);
      if (block.getType().isAir()) {
        continue;
      }
      if ((y >= minY && hazardous(block))
          || block.getCollisionShape().overlaps(body.clone().shift(-x, -y, -z))) {
        return true;
      }
    }
    return false;
  }

  /**
   * {@link #arrival(Player, Location, int)}, choosing only among spots {@code reachable} accepts
   * (given as the feet location of the spot, facing as {@code wanted} faces).
   */
  public Result<Location, CastProblem> arrival(
      Player caster, Location wanted, int radius, Predicate<Location> reachable) {
    var world = wanted.getWorld();
    var origin = new BlockPos(wanted.getBlockX(), wanted.getBlockY(), wanted.getBlockZ());
    var spot =
        SafeSpots.nearest(
            probe(world), origin, radius, pos -> reachable.test(standing(world, pos, wanted)));
    if (spot.isEmpty()) {
      return Result.err(CastProblem.refused(new Refusal.NoSafeSpot()));
    }
    var destination = standing(world, spot.get(), wanted);
    return guard
        .denial(caster, ProtectedAction.TELEPORT_INTO, destination)
        .<Result<Location, CastProblem>>map(reason -> Result.err(new CastProblem.Protected(reason)))
        .orElseGet(() -> Result.ok(destination));
  }

  private static Location standing(World world, BlockPos pos, Location facing) {
    var feet = pos.feet();
    return new Location(world, feet.x(), feet.y(), feet.z(), facing.getYaw(), facing.getPitch());
  }

  /**
   * True when nothing solid lies between {@code from} and the body of someone standing at {@code
   * feet}: a teleport never passes through a wall.
   */
  public static boolean clearPath(Location from, Location feet) {
    var body = feet.clone().add(0, BODY_HEIGHT, 0);
    var delta = body.toVector().subtract(from.toVector());
    var distance = delta.length();
    if (distance < MIN_TRACE) {
      return true;
    }
    return from.getWorld()
            .rayTraceBlocks(from, delta.normalize(), distance, FluidCollisionMode.NEVER, true)
        == null;
  }

  /** Moves {@code caster} to {@code destination}; false if another plugin cancels the move. */
  public static boolean teleport(Player caster, Location destination) {
    if (!caster.teleport(destination, PlayerTeleportEvent.TeleportCause.PLUGIN)) {
      return false;
    }
    caster.setFallDistance(0);
    return true;
  }
}
