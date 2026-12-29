package com.shepherdjerred.thestorm.stats.adapter.paper;

import com.destroystokyo.paper.event.server.ServerTickEndEvent;
import com.shepherdjerred.thestorm.core.metrics.GameMetrics;
import com.shepherdjerred.thestorm.stats.app.TickDurationHistogram;
import com.shepherdjerred.thestorm.stats.domain.WorldBucket;
import com.shepherdjerred.thestorm.stats.domain.WorldClassifier;
import java.util.List;
import org.bukkit.event.EventHandler;
import org.bukkit.event.EventPriority;
import org.bukkit.event.Listener;
import org.bukkit.event.world.ChunkLoadEvent;

/** Observes Paper tick and chunk activity without asking for chunks or scanning entities. */
public final class PerformanceListener implements Listener {

  private static final String NEW = "new";
  private static final String EXISTING = "existing";

  private final TickDurationHistogram ticks;
  private final GameMetrics.Counter chunkLoads;

  public PerformanceListener(TickDurationHistogram ticks, GameMetrics metrics) {
    this.ticks = ticks;
    this.chunkLoads =
        metrics.counter(
            "thestorm_world_chunk_loads_total",
            "Chunk load events per world, split by whether the chunk was newly generated.",
            List.of("world", "kind"));
    for (var world : WorldBucket.values()) {
      initializeWorld(world.wire());
    }
    initializeWorld(WorldClassifier.loadLabel("rwf_lobby"));
  }

  private void initializeWorld(String world) {
    chunkLoads.add(0, world, NEW);
    chunkLoads.add(0, world, EXISTING);
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onTickEnd(ServerTickEndEvent event) {
    ticks.observe(event.getTickDuration());
  }

  @EventHandler(priority = EventPriority.MONITOR)
  public void onChunkLoad(ChunkLoadEvent event) {
    chunkLoads.increment(
        WorldClassifier.loadLabel(event.getWorld().getName()), event.isNewChunk() ? NEW : EXISTING);
  }
}
