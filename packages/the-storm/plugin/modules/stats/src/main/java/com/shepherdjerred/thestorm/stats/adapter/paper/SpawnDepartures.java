package com.shepherdjerred.thestorm.stats.adapter.paper;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.stats.app.StatsService;
import java.time.Duration;
import org.bukkit.event.HandlerList;

/** Runs the {@link SpawnDepartureTracker} for as long as the stats module is enabled. */
public final class SpawnDepartures {

  private static final Duration CHECK_INTERVAL = Duration.ofSeconds(5);

  private SpawnDepartures() {}

  /**
   * Tracks Spawn Town departures when the towns module publishes Spawn Town. Without it, no
   * departure is observed and snapshots carry a null {@code journey}, which the ingest contract
   * reads as "not tracked".
   */
  public static Cancellable start(
      ModuleContext context,
      StatsPaperPorts ports,
      PlayerStateReader stateReader,
      StatsService service) {
    if (ports.spawnTown().isEmpty()) {
      context
          .logger()
          .warn("Spawn Town is not published (towns module disabled); not tracking departures");
      return () -> {};
    }
    var server = context.plugin().getServer();
    var tracker =
        new SpawnDepartureTracker(
            new SpawnDepartureTracker.Dependencies(
                server,
                ports.spawnTown().orElseThrow(),
                stateReader,
                service.store(),
                context.scheduler().mainThread(),
                context.logger()));
    server.getPluginManager().registerEvents(tracker, context.plugin());
    tracker.trackOnline();
    var task =
        context.scheduler().repeatOnMainThread(CHECK_INTERVAL, CHECK_INTERVAL, tracker::check);
    return () -> {
      task.cancel();
      HandlerList.unregisterAll(tracker);
    };
  }
}
