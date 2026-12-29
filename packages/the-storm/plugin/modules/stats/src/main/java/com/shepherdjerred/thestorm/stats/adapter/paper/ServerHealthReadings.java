package com.shepherdjerred.thestorm.stats.adapter.paper;

import org.bukkit.World;
import org.jspecify.annotations.Nullable;

/**
 * Seam over Paper's server- and world-level health getters so {@link ServerHealthSampler} can let
 * real read failures propagate while unit tests supply deterministic readings.
 */
interface ServerHealthReadings {

  double[] tps();

  double averageTickTimeMs();

  long[] tickTimesNanos();

  int loadedChunks(World world);

  int entityCount(World world);

  int tickableBlockEntities(World world);

  @Nullable Integer simulationDistance(World world);

  @Nullable Integer monsterSpawnLimit(World world);

  @Nullable Integer animalSpawnLimit(World world);
}
