package com.shepherdjerred.thestorm.skytravel;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.core.world.GeneratedWorlds;
import com.shepherdjerred.thestorm.skytravel.adapter.db.JooqFlightStore;
import com.shepherdjerred.thestorm.skytravel.adapter.grim.GrimFlightChecks;
import com.shepherdjerred.thestorm.skytravel.adapter.livemap.LiveMapTowers;
import com.shepherdjerred.thestorm.skytravel.adapter.paper.LaunchFlights;
import com.shepherdjerred.thestorm.skytravel.app.FlightChecks;
import com.shepherdjerred.thestorm.skytravel.domain.LaunchConfig;
import org.jspecify.annotations.Nullable;

/** Public Skylands beacons. Follows qol so combat restrictions cannot be bypassed. */
public final class SkytravelModule implements StormModule {
  private @Nullable LaunchFlights flights;
  private @Nullable LiveMapTowers map;

  @Override
  public String id() {
    return "skytravel";
  }

  @Override
  public void enable(ModuleContext context) {
    var config = context.loadConfig("skytravel.json", LaunchConfig.class);
    var world = context.plugin().getServer().getWorld(config.world());
    var generated = GeneratedWorlds.from(context.services());
    if (generated.isMissing(config.world()) || generated.isReplacement(config.world())) {
      retired(context, config);
      return;
    }
    if (world == null) throw new IllegalStateException("Skylands launch world is not loaded");
    context.database().migrate(id(), getClass().getClassLoader());
    var checks =
        context.plugin().getServer().getPluginManager().getPlugin("GrimAC") == null
            ? FlightChecks.absent()
            : new GrimFlightChecks();
    var runtime =
        new LaunchFlights(context, config, new JooqFlightStore(context.database()), checks);
    flights = runtime;
    context.services().require(PlayerResetRegistry.class).register(id(), runtime::reset);
    runtime.start();
    if (context.plugin().getServer().getPluginManager().getPlugin("BlueMap") != null) {
      var markers = new LiveMapTowers(world, config);
      map = markers;
      markers.start(context.scheduler());
    }
  }

  /**
   * The towers stood on the islands of the first Skylands. In any other world nothing launches,
   * nothing is guarded and the map shows no beacon. Only a player's reset still reaches the flights
   * stored before.
   */
  private void retired(ModuleContext context, LaunchConfig config) {
    context.database().migrate(id(), getClass().getClassLoader());
    var store = new JooqFlightStore(context.database());
    context.services().require(PlayerResetRegistry.class).register(id(), store::reset);
    context.logger().info("Skylands beacons are retired: {} has no towers", config.world());
  }

  @Override
  public void disable() {
    var runtime = flights;
    if (runtime != null) runtime.stop();
    var markers = map;
    if (markers != null) markers.stop();
  }
}
