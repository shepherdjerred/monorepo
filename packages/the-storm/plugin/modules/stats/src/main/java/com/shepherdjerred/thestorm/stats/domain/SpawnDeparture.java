package com.shepherdjerred.thestorm.stats.domain;

import java.util.Set;

/**
 * A player has left Spawn Town the first time they are seen playing survival in a survival world
 * outside Spawn Town. Arena, RWF, creative and unclassified worlds never count.
 */
public final class SpawnDeparture {

  private static final Set<WorldBucket> SURVIVAL_WORLDS =
      Set.of(
          WorldBucket.FRONTIER,
          WorldBucket.WORLD,
          WorldBucket.MAP2,
          WorldBucket.SKYLANDS,
          WorldBucket.WORLD_NETHER,
          WorldBucket.WORLD_THE_END);

  private SpawnDeparture() {}

  /** Whether this observation shows the player outside Spawn Town in survival play. */
  public static boolean leftSpawn(WorldBucket world, GameModeBucket mode, boolean insideSpawnTown) {
    return SURVIVAL_WORLDS.contains(world) && mode == GameModeBucket.SURVIVAL && !insideSpawnTown;
  }
}
