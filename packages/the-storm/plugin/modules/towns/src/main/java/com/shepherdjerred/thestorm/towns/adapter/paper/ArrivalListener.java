package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.towns.domain.TownsCopy;
import com.shepherdjerred.thestorm.towns.domain.land.Land;
import com.shepherdjerred.thestorm.towns.domain.protection.Act;
import com.shepherdjerred.thestorm.towns.domain.protection.Action;
import com.shepherdjerred.thestorm.towns.domain.protection.Subject;
import java.util.Optional;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.Server;
import org.bukkit.World;
import org.bukkit.block.Block;
import org.bukkit.block.BlockFace;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerRespawnEvent;

/**
 * Respawning at a bed or anchor inside a town a player may no longer teleport into (after leaving
 * it or being removed) puts them on the nearest loaded wilderness instead, or on a permitted world
 * spawn. Logging in is never redirected: players who logged out inside a town stay where they
 * logged out.
 */
final class ArrivalListener implements Listener {

  private static final Act ARRIVE = new Act(Action.TELEPORT_INTO, Subject.LOCATION);

  /** How many chunks out, in rings, to look for wilderness before falling back to spawn. */
  private static final int SEARCH_CHUNKS = 16;

  private final Guard guard;
  private final Server server;
  private final SpawnChunkKeeper spawnChunks;

  ArrivalListener(Guard guard, Server server, SpawnChunkKeeper spawnChunks) {
    this.guard = guard;
    this.server = server;
    this.spawnChunks = spawnChunks;
  }

  @EventHandler(priority = EventPriority.HIGH)
  void onRespawn(PlayerRespawnEvent event) {
    var player = event.getPlayer();
    var at = event.getRespawnLocation();
    if (!guard.permitsQuietly(player, ARRIVE, guard.land(at))) {
      var safe = nearestWilderness(player, at);
      if (safe.isPresent()) {
        event.setRespawnLocation(safe.get());
      } else {
        player.kick(Component.text(TownsCopy.denialArrivalKickNoRespawn()));
      }
    }
  }

  /**
   * Finds a safe loaded wilderness chunk without generating terrain or blocking on chunk I/O, or
   * falls back to an already-loaded, permitted world spawn (retained asynchronously by {@link
   * SpawnChunkKeeper}), then the primary world's spawn.
   */
  Optional<Location> nearestWilderness(org.bukkit.entity.Player player, Location from) {
    var world = Guard.world(from);
    for (var ring = 1; ring <= SEARCH_CHUNKS; ring++) {
      var found = ringSpot(player, from, ring);
      if (found.isPresent()) {
        return found;
      }
    }
    return spawnFallback(player, world);
  }

  private Optional<Location> spawnFallback(org.bukkit.entity.Player player, World world) {
    var sameWorld = permittedSpawn(player, world);
    if (sameWorld.isPresent()) {
      return sameWorld;
    }
    var worlds = server.getWorlds();
    if (!worlds.isEmpty()) {
      var primary = worlds.getFirst();
      if (!primary.equals(world)) {
        return permittedSpawn(player, primary);
      }
    }
    return Optional.empty();
  }

  private Optional<Location> permittedSpawn(org.bukkit.entity.Player player, World world) {
    var spawn = world.getSpawnLocation();
    if (!guard.permitsQuietly(player, ARRIVE, guard.land(spawn))) {
      return Optional.empty();
    }
    var chunkX = spawn.getBlockX() >> 4;
    var chunkZ = spawn.getBlockZ() >> 4;
    if (!world.isChunkLoaded(chunkX, chunkZ)) {
      spawnChunks.prepare(world);
      return Optional.empty();
    }
    if (safe(spawn)) {
      return Optional.of(spawn);
    }
    var above = surface(world, spawn.getBlockX(), spawn.getBlockZ());
    return above.filter(spot -> guard.permitsQuietly(player, ARRIVE, guard.land(spot)));
  }

  private Optional<Location> ringSpot(org.bukkit.entity.Player player, Location from, int ring) {
    var world = Guard.world(from);
    var chunkX = from.getBlockX() >> 4;
    var chunkZ = from.getBlockZ() >> 4;
    for (var dx = -ring; dx <= ring; dx++) {
      for (var dz = -ring; dz <= ring; dz++) {
        if (Math.max(Math.abs(dx), Math.abs(dz)) != ring) {
          continue;
        }
        var candidate = candidate(player, world, chunkX + dx, chunkZ + dz);
        if (candidate.isPresent()) {
          return candidate;
        }
      }
    }
    return Optional.empty();
  }

  private Optional<Location> candidate(org.bukkit.entity.Player player, World world, int x, int z) {
    if (!world.isChunkLoaded(x, z)) {
      return Optional.empty();
    }
    var spot = surface(world, (x << 4) + 8, (z << 4) + 8);
    if (spot.isEmpty()) {
      return Optional.empty();
    }
    var land = guard.land(spot.get());
    return land instanceof Land.Wilderness && guard.permitsQuietly(player, ARRIVE, land)
        ? spot
        : Optional.empty();
  }

  private static Optional<Location> surface(World world, int x, int z) {
    if (world.getEnvironment() == World.Environment.NETHER) {
      return Optional.empty();
    }
    var ground = world.getHighestBlockAt(x, z);
    if (ground.getY() + 2 >= world.getMaxHeight()) {
      return Optional.empty();
    }
    var spot = ground.getLocation().add(0.5, 1, 0.5);
    return safe(spot) ? Optional.of(spot) : Optional.empty();
  }

  private static boolean safe(Location spot) {
    var feet = spot.getBlock();
    var head = feet.getRelative(BlockFace.UP);
    var ground = feet.getRelative(BlockFace.DOWN);
    return safeGround(ground) && safeAir(feet) && safeAir(head);
  }

  private static boolean safeGround(Block ground) {
    var type = ground.getType();
    return type.isSolid()
        && type != Material.CACTUS
        && type != Material.MAGMA_BLOCK
        && type != Material.CAMPFIRE
        && type != Material.SOUL_CAMPFIRE;
  }

  private static boolean safeAir(Block block) {
    var type = block.getType();
    return !type.isSolid()
        && !block.isLiquid()
        && type != Material.FIRE
        && type != Material.SOUL_FIRE
        && type != Material.POWDER_SNOW
        && type != Material.SWEET_BERRY_BUSH;
  }
}
