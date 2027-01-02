package com.shepherdjerred.thestorm.skylands;

import com.shepherdjerred.thestorm.core.flags.FlagSnapshots;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.StormModule;
import com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry;
import com.shepherdjerred.thestorm.core.schedule.Cancellable;
import com.shepherdjerred.thestorm.core.world.GeneratedWorlds;
import com.shepherdjerred.thestorm.core.world.RareFinds;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.skylands.adapter.db.JooqBossKillStore;
import com.shepherdjerred.thestorm.skylands.adapter.paper.BossKillListener;
import com.shepherdjerred.thestorm.skylands.adapter.paper.PlaceNames;
import com.shepherdjerred.thestorm.skylands.adapter.paper.SkylandsTerrain;
import com.shepherdjerred.thestorm.skylands.adapter.paper.SkylandsWorlds;
import com.shepherdjerred.thestorm.skylands.adapter.paper.WorldEntryListener;
import com.shepherdjerred.thestorm.skylands.adapter.remote.FlagsSkylandsAccess;
import com.shepherdjerred.thestorm.skylands.app.AccessList;
import com.shepherdjerred.thestorm.skylands.app.BossKills;
import com.shepherdjerred.thestorm.skylands.app.SkylandsAssets;
import com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces;
import com.shepherdjerred.thestorm.skylands.app.SkylandsSpots;
import com.shepherdjerred.thestorm.skylands.app.SkylandsWorld;
import com.shepherdjerred.thestorm.skylands.domain.RareFindsConfig;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsConfig;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsCopy;
import com.shepherdjerred.thestorm.skylands.domain.SkylandsFormat;
import java.time.Duration;
import java.util.Optional;
import java.util.stream.Collectors;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.entity.EntityType;
import org.bukkit.entity.Player;
import org.jspecify.annotations.Nullable;

/**
 * Creates or loads the skylands world with its generator and publishes {@link SkylandsWorld}.
 * Modules that use the world come after this one. When the world cannot be loaded it is closed to
 * everybody, declared missing in {@link GeneratedWorlds}, and the server runs without it.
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
    var kills = trackKills(context);
    var config = context.loadConfig("skylands.json", SkylandsConfig.class);
    var assets = context.services().require(SkylandsAssets.class);
    SkylandsWorlds.open(
            context.plugin(), config, () -> SkylandsTerrain.of(context.plugin(), config, assets))
        .ifPresentOrElse(
            opened -> loaded(context, config, opened, kills),
            () -> closed(context, config.world()));
  }

  /** Kills count from now on even while the world itself is closed. */
  private BossKills trackKills(ModuleContext context) {
    context.database().migrate(id(), SkylandsModule.class.getClassLoader());
    var kills = new BossKills(new JooqBossKillStore(context.database()), context.time());
    context.services().require(PlayerResetRegistry.class).register(id(), kills::reset);
    var _ =
        kills
            .load()
            .whenComplete((_, failure) -> {
              if (failure != null) context.logger().error("Could not read the boss kills", failure);
            });
    var plugin = context.plugin();
    plugin
        .getServer()
        .getPluginManager()
        .registerEvents(
            new BossKillListener((player, boss) -> {
              var _ =
                  kills
                      .credit(player, boss)
                      .whenComplete((_, failure) -> {
                        if (failure != null) {
                          context.logger().error("Could not store a {} kill", boss, failure);
                        }
                      });
            }),
            plugin);
    return kills;
  }

  private void loaded(
      ModuleContext context, SkylandsConfig config, SkylandsWorlds.Opened opened, BossKills kills) {
    var world = opened.world();
    context
        .services()
        .require(GeneratedWorlds.class)
        .loaded(
            world.getName(),
            new GeneratedWorlds.Generation(
                config.generation(), config.terrain() == SkylandsFormat.LAYERED, world.getUID()));
    context.services().provide(SkylandsWorld.class, new SkylandsWorld(world.getName()));
    opened
        .sites()
        .ifPresent(sites -> {
          context.services().provide(SkylandsPlaces.class, sites.places());
          context.services().provide(SkylandsSpots.class, sites.spots());
          naming = PlaceNames.start(context, world, sites.places());
        });
    guardEntry(context, world.getName(), new AccessList(kills));
    context
        .logger()
        .info(
            "{} module loaded {} (seed {}, spawn {})",
            id(),
            world.getName(),
            world.getSeed(),
            world.getSpawnLocation().toVector());
  }

  /** Everyone is refused, listed or not, and the modules that name the world do without it. */
  private static void closed(ModuleContext context, String world) {
    context.services().require(GeneratedWorlds.class).missing(world);
    var refusal = new WorldEntry.Refusal(Component.text(SkylandsCopy.entryClosed()), true);
    context.services().require(WorldEntry.class).restrict(world, _ -> Optional.of(refusal));
  }

  private void guardEntry(ModuleContext context, String world, AccessList access) {
    var services = context.services();
    var entry = services.require(WorldEntry.class);
    entry.restrict(world, access);
    var listener =
        new WorldEntryListener(entry, services.require(SealedWorlds.class), SkylandsModule::move);
    var plugin = context.plugin();
    plugin.getServer().getPluginManager().registerEvents(listener, plugin);
    var finds = services.require(RareFinds.class);
    var home = rareFindsHome(context, world);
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
                            if (failure != null) {
                              context
                                  .logger()
                                  .warn("Could not read the Skylands access list", failure);
                              return;
                            }
                            access.update(current);
                            finds.home(current.open() ? Optional.of(home) : Optional.empty());
                          });
                });
  }

  private static RareFinds.Home rareFindsHome(ModuleContext context, String world) {
    var config = context.loadConfig("rare-finds.yml", RareFindsConfig.class);
    var kept =
        config.kept().stream().map(EntityType::valueOf).collect(Collectors.toUnmodifiableSet());
    return new RareFinds.Home(world, config.elsewhere(), kept);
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
