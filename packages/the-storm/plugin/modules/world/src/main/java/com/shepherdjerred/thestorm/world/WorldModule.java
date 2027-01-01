package com.shepherdjerred.thestorm.world;

import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.world.GeneratedWorlds;
import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.world.adapter.livemap.LiveMapBorders;
import com.shepherdjerred.thestorm.world.adapter.paper.AmbientBarks;
import com.shepherdjerred.thestorm.world.adapter.paper.EmptyServerArrival;
import com.shepherdjerred.thestorm.world.adapter.paper.NetherReturns;
import com.shepherdjerred.thestorm.world.adapter.paper.SimulationLoad;
import com.shepherdjerred.thestorm.world.adapter.paper.WindmillMerchant;
import com.shepherdjerred.thestorm.world.adapter.paper.WorldPaper;
import com.shepherdjerred.thestorm.world.adapter.paper.WorldTime;
import com.shepherdjerred.thestorm.world.adapter.remote.FlagsMerchantGate;
import com.shepherdjerred.thestorm.world.adapter.remote.FlagsSimulationGate;
import com.shepherdjerred.thestorm.world.app.MerchantGate;
import com.shepherdjerred.thestorm.world.app.SimulationState;
import com.shepherdjerred.thestorm.world.app.WildWorlds;
import com.shepherdjerred.thestorm.world.domain.BorderOutline;
import com.shepherdjerred.thestorm.world.domain.WorldConfig;
import java.net.URI;
import org.jspecify.annotations.Nullable;

/**
 * Validates the provisioned extra overworlds, publishes {@link WildWorlds}, and runs the main-world
 * arrival barks and windmill merchant.
 */
public final class WorldModule implements StormModule {

  private @Nullable FlagsMerchantGate merchantGate;
  private @Nullable SimulationLoad simulation;
  private @Nullable LiveMapBorders borders;

  @Override
  public String id() {
    return "world";
  }

  @Override
  public void enable(ModuleContext context) {
    var config = context.loadConfig("world.yml", WorldConfig.class);
    var worlds =
        WorldPaper.install(
            context.plugin().getServer(), config, GeneratedWorlds.from(context.services()));
    var worldTime = new WorldTime(context.plugin().getServer(), worlds, context.services());
    context.scheduler().repeatOnMainThread(WorldTime.PERIOD, WorldTime.PERIOD, worldTime::sample);
    context
        .plugin()
        .getServer()
        .getPluginManager()
        .registerEvents(
            new NetherReturns(worlds, worldTime, context.services().require(WorldEntry.class)),
            context.plugin());
    context
        .plugin()
        .getServer()
        .getPluginManager()
        .registerEvents(new EmptyServerArrival(context.plugin().getServer()), context.plugin());
    WorldPaper.circles(
            context.plugin().getServer(),
            config,
            context.scheduler().mainThread(),
            context.hud().actionBars())
        .ifPresent(circles ->
            context
                .plugin()
                .getServer()
                .getPluginManager()
                .registerEvents(circles, context.plugin()));
    context.services().provide(WildWorlds.class, worlds);
    if (context.plugin().getServer().getPluginManager().getPlugin("BlueMap") != null) {
      var map =
          new LiveMapBorders(
              context.plugin().getServer(),
              config.borders().stream().map(BorderOutline::of).toList());
      map.start(context.scheduler());
      borders = map;
    }
    var base = System.getenv("FLAGS_URL");
    var deployment = System.getenv("FLAGS_DEPLOYMENT");
    FlagsSimulationGate simulationGate = null;
    if (base != null && !base.isBlank() && deployment != null && !deployment.isBlank()) {
      simulationGate = new FlagsSimulationGate(URI.create(base), deployment);
    }
    simulation =
        new SimulationLoad(
            context.plugin().getServer(), context.scheduler(), simulationGate, context.time());
    simulation.start();
    context.services().provide(SimulationState.class, simulation);
    // Portal return worlds and recent world time live in vanilla player data, which the account
    // reset erases.
    context.database().migrate(id(), WorldModule.class.getClassLoader());
    context
        .services()
        .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
        .stateless(id());
    if (config.ambient().enabled()) {
      context
          .plugin()
          .getServer()
          .getPluginManager()
          .registerEvents(
              new AmbientBarks(context.plugin(), config.ambient(), context.time()),
              context.plugin());
    }
    if (config.merchant().enabled()) {
      MerchantGate merchantRollout;
      if (base == null || base.isBlank() || deployment == null || deployment.isBlank()) {
        merchantRollout = player -> java.util.concurrent.CompletableFuture.completedFuture(false);
      } else {
        var remote = new FlagsMerchantGate(URI.create(base), deployment);
        merchantGate = remote;
        merchantRollout = remote;
      }
      context
          .plugin()
          .getServer()
          .getPluginManager()
          .registerEvents(
              new WindmillMerchant(
                  context.plugin(),
                  config.merchant(),
                  new WindmillMerchant.Services(
                      context.time(),
                      context.logger(),
                      merchantRollout,
                      context.scheduler().mainThread())),
              context.plugin());
    }
    context.logger().info("{} module loaded {}", id(), worlds.defaultWorld().name());
  }

  @Override
  public void disable() {
    if (borders != null) {
      borders.stop();
      borders = null;
    }
    if (merchantGate != null) {
      merchantGate.close();
      merchantGate = null;
    }
    if (simulation != null) {
      simulation.close();
      simulation = null;
    }
  }
}
