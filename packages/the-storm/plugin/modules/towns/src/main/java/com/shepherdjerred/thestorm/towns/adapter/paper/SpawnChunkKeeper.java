package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.CompletableFuture;
import org.bukkit.Chunk;
import org.bukkit.Server;
import org.bukkit.World;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.world.SpawnChangeEvent;
import org.bukkit.event.world.WorldLoadEvent;
import org.bukkit.event.world.WorldUnloadEvent;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;

/**
 * Prepares and retains each eligible world's spawn chunk asynchronously through {@link
 * ChunkTickets} so {@link ArrivalListener} can redirect forbidden respawns without blocking Paper's
 * main thread on chunk I/O. Main thread only.
 */
final class SpawnChunkKeeper implements Listener, AutoCloseable {

  @FunctionalInterface
  interface ChunkLoader {
    CompletableFuture<Chunk> load(World world, int chunkX, int chunkZ);
  }

  record Parts(Server server, ChunkTickets tickets, Scheduler scheduler, Logger logger) {}

  private record HeldChunk(World world, int x, int z) {}

  private final Parts parts;
  private final ChunkLoader loader;
  private final Map<String, HeldChunk> held = new HashMap<>();
  private final Map<String, HeldChunk> pending = new HashMap<>();
  private boolean closed;

  SpawnChunkKeeper(Parts parts) {
    this(parts, (world, x, z) -> world.getChunkAtAsync(x, z, false));
  }

  SpawnChunkKeeper(Parts parts, ChunkLoader loader) {
    this.parts = parts;
    this.loader = loader;
  }

  void start() {
    for (var world : parts.server().getWorlds()) {
      prepare(world);
    }
  }

  @EventHandler
  void onLoad(WorldLoadEvent event) {
    prepare(event.getWorld());
  }

  @EventHandler
  void onSpawn(SpawnChangeEvent event) {
    prepare(event.getWorld());
  }

  @EventHandler(priority = EventPriority.MONITOR, ignoreCancelled = true)
  void onUnload(WorldUnloadEvent event) {
    release(event.getWorld().getName());
  }

  /** Asynchronously loads (without generating) and retains {@code world}'s current spawn chunk. */
  void prepare(World world) {
    if (closed || !eligible(world)) {
      return;
    }
    var worldName = world.getName();
    var target = spawnChunk(world);
    if (sameCoords(held.get(worldName), target)) {
      pending.remove(worldName);
      return;
    }
    if (sameCoords(pending.get(worldName), target)) {
      return;
    }
    if (world.isChunkLoaded(target.x(), target.z())) {
      pending.remove(worldName);
      commitHold(worldName, target);
      return;
    }
    pending.put(worldName, target);
    var _ =
        loader
            .load(world, target.x(), target.z())
            .whenComplete((chunk, failure) ->
                parts
                    .scheduler()
                    .runOnMainThread(() -> finishLoad(worldName, target, chunk != null, failure)));
  }

  @Override
  public void close() {
    closed = true;
    pending.clear();
    for (var entry : Map.copyOf(held).entrySet()) {
      parts.tickets().release(entry.getValue().world(), entry.getValue().x(), entry.getValue().z());
      held.remove(entry.getKey());
    }
  }

  private void finishLoad(
      String worldName, HeldChunk target, boolean present, @Nullable Throwable failure) {
    if (sameCoords(pending.get(worldName), target)) {
      pending.remove(worldName);
    }
    if (closed) {
      return;
    }
    if (failure != null) {
      parts
          .logger()
          .warn(
              "Could not prepare respawn fallback chunk ({}, {}) in {}",
              target.x(),
              target.z(),
              worldName,
              failure);
      return;
    }
    if (!present) {
      return;
    }
    var liveWorld = parts.server().getWorld(worldName);
    if (liveWorld == null || !eligible(liveWorld)) {
      return;
    }
    if (sameCoords(spawnChunk(liveWorld), target)) {
      commitHold(worldName, new HeldChunk(liveWorld, target.x(), target.z()));
    }
  }

  private void commitHold(String worldName, HeldChunk target) {
    var previous = held.get(worldName);
    if (sameCoords(previous, target)) {
      return;
    }
    parts.tickets().hold(target.world(), target.x(), target.z());
    held.put(worldName, target);
    if (previous != null) {
      parts.tickets().release(previous.world(), previous.x(), previous.z());
    }
  }

  private void release(String worldName) {
    pending.remove(worldName);
    var previous = held.remove(worldName);
    if (previous != null) {
      parts.tickets().release(previous.world(), previous.x(), previous.z());
    }
  }

  private static boolean eligible(World world) {
    return !"creative".equals(world.getName())
        && world.getEnvironment() != World.Environment.THE_END;
  }

  private static HeldChunk spawnChunk(World world) {
    var spawn = world.getSpawnLocation();
    return new HeldChunk(world, spawn.getBlockX() >> 4, spawn.getBlockZ() >> 4);
  }

  private static boolean sameCoords(@Nullable HeldChunk a, @Nullable HeldChunk b) {
    return a != null && b != null && a.x() == b.x() && a.z() == b.z();
  }
}
