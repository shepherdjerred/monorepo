package com.shepherdjerred.thestorm.skylands;

import com.shepherdjerred.thestorm.core.flags.FlagSnapshots;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.skylands.adapter.paper.PlaceNames;
import com.shepherdjerred.thestorm.skylands.adapter.paper.SkylandsWorlds;
import com.shepherdjerred.thestorm.skylands.adapter.paper.WorldEntryListener;
import com.shepherdjerred.thestorm.skylands.adapter.remote.FlagsSkylandsAccess;
import com.shepherdjerred.thestorm.skylands.app.AccessList;
import com.shepherdjerred.thestorm.skylands.app.SkylandsAssets;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces;
import com.shepherdjerred.thestorm.skylands.app.SkylandsWorld;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsConfig;
import java.time.Duration;
import org.bukkit.Location;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/**
 * Creates or loads the skylands world with its generator and publishes {@link SkylandsWorld}.
 * Modules that use the world come after this one.
 */
public final class SkylandsModule implements StormModule {
  /** How often the access list is read again, and players who lost access are sent out. */
  private static final Duration ACCESS_REFRESH = Duration.ofSeconds(10);

  private @Nullable Cancellable refreshing;
  private @Nullable Cancellable naming;

  @Override
  public String id() {
    return "skylands";
  }

  @Override
  public void enable(ModuleContext context) {
    context
        .services()
        .require(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class)
        .stateless(id());
    var config = context.loadConfig("skylands.json", SkylandsConfig.class);
    var world =
        SkylandsWorlds.install(
            context.plugin(), config, context.services().require(SkylandsAssets.class));
    context.services().provide(SkylandsWorld.class, new SkylandsWorld(world.getName()));
    context
        .services()
        .find(SkylandsPlaces.class)
        .ifPresent(places -> naming = PlaceNames.start(context, world, places));
    guardEntry(context, world.getName());
    context
        .logger()
        .info(
            "{} module loaded {} (seed {}, spawn {})",
            id(),
            world.getName(),
            world.getSeed(),
            world.getSpawnLocation().toVector());
  }

  private void guardEntry(ModuleContext context, String world) {
    var services = context.services();
    var entry = services.require(WorldEntry.class);
    var access = new AccessList();
    entry.restrict(world, access);
    var listener =
        new WorldEntryListener(entry, services.require(SealedWorlds.class), SkylandsModule::move);
    var plugin = context.plugin();
    plugin.getServer().getPluginManager().registerEvents(listener, plugin);
    var flags = new FlagsSkylandsAccess(services.require(FlagSnapshots.class));
    refreshing =
        context
            .scheduler()
            .repeatOnMainThread(
                Duration.ZERO,
                ACCESS_REFRESH,
                () -> {
                  listener.sendOut(context.plugin().getServer());
                  var _ =
                      flags
                          .read()
                          .whenComplete((current, failure) -> {
                            if (failure == null) access.update(current);
                            else
                              context
                                  .logger()
                                  .warn("Could not read the Skylands access list", failure);
                          });
                });
  }

  private static void move(Player player, Location destination) {
    var _ = player.teleportAsync(destination);
  }

  @Override
  public void disable() {
    if (naming != null) {
      naming.cancel();
      naming = null;
    }
    if (refreshing != null) {
      refreshing.cancel();
      refreshing = null;
    }
  }
}
