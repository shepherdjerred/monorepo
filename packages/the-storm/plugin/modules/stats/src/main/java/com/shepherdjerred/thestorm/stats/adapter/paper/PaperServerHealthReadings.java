package com.shepherdjerred.thestorm.stats.adapter.paper;

import java.util.Objects;
import org.bukkit.Server;
import org.bukkit.World;
import org.bukkit.entity.SpawnCategory;
import org.jspecify.annotations.Nullable;

/**
 * Production {@link ServerHealthReadings} backed directly by Paper's {@link Server} and {@link
 * World} APIs with no fallback suppression.
 */
final class PaperServerHealthReadings implements ServerHealthReadings {

  private final Server server;

  PaperServerHealthReadings(Server server) {
    this.server = Objects.requireNonNull(server, "server");
  }

  @Override
  public double[] tps() {
    return server.getTPS();
  }

  @Override
  public double averageTickTimeMs() {
    return server.getAverageTickTime();
  }

  @Override
  public long[] tickTimesNanos() {
    return server.getTickTimes();
  }

  @Override
  public int loadedChunks(World world) {
    return world.getLoadedChunks().length;
  }

  @Override
  public int entityCount(World world) {
    return world.getEntityCount();
  }

  @Override
  public int tickableBlockEntities(World world) {
    return world.getTickableTileEntityCount();
  }

  @Override
  public @Nullable Integer simulationDistance(World world) {
    return world.getSimulationDistance();
  }

  @Override
  public @Nullable Integer monsterSpawnLimit(World world) {
    return world.getSpawnLimit(SpawnCategory.MONSTER);
  }

  @Override
  public @Nullable Integer animalSpawnLimit(World world) {
    return world.getSpawnLimit(SpawnCategory.ANIMAL);
  }
}
