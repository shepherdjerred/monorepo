package com.shepherdjerred.thestorm.stats.adapter.paper;

import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import org.bukkit.event.HandlerList;

/** Starts the block, dragon and distance counts. */
public final class WorldActivityCounts {

  private WorldActivityCounts() {}

  /** Registers the listeners and the distance sampler; run the result to stop them. */
  public static Runnable start(ModuleContext context) {
    var server = context.plugin().getServer();
    var counters = context.services().require(GameCounters.class);
    var blocks = new BlockAndDragonCounts(counters);
    var distance = new DistanceCounts(counters, server);
    server.getPluginManager().registerEvents(blocks, context.plugin());
    server.getPluginManager().registerEvents(distance, context.plugin());
    var sampling =
        context
            .scheduler()
            .repeatOnMainThread(DistanceCounts.PERIOD, DistanceCounts.PERIOD, distance::sample);
    return () -> {
      sampling.cancel();
      HandlerList.unregisterAll(blocks);
      HandlerList.unregisterAll(distance);
    };
  }
}
