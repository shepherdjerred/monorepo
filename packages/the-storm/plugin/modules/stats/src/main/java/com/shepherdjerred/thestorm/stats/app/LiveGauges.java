package com.shepherdjerred.thestorm.stats.app;

import java.time.Instant;
import java.util.Map;
import org.jspecify.annotations.Nullable;

/**
 * Server health read on the main thread for the metrics endpoint: tick rate and times over the last
 * 100 ticks, players, and per-world load keyed by world bucket wire id.
 */
public record LiveGauges(
    Instant sampledAt,
    double tps1m,
    double tps5m,
    double tps15m,
    double msptAvg,
    double msptP50,
    double msptP95,
    double msptMax,
    int playersOnline,
    int botsOnline,
    int playersMax,
    int pingMaxMs,
    Map<String, WorldLoad> worlds,
    @Nullable Integer simulationLevel,
    @Nullable Integer simulationDistance,
    @Nullable Integer monsterCap,
    @Nullable Integer animalCap,
    int voiceConnectedPlayers,
    int voiceActiveGroups,
    TickDurationHistogram.Snapshot tickDuration,
    @Nullable Long mainThreadCpuNanos) {

  public LiveGauges {
    worlds = Map.copyOf(worlds);
  }

  /** Humans, loaded chunks, entities and tickable block entities in one world bucket. */
  public record WorldLoad(int players, int loadedChunks, int entities, int tickableBlockEntities) {

    public WorldLoad plus(WorldLoad other) {
      return new WorldLoad(
          players + other.players,
          loadedChunks + other.loadedChunks,
          entities + other.entities,
          tickableBlockEntities + other.tickableBlockEntities);
    }
  }
}
