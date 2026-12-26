package com.shepherdjerred.thestorm.core.module;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.commands.CatalogCommands;
import com.shepherdjerred.thestorm.core.commands.CommandRegistrar;
import com.shepherdjerred.thestorm.core.compute.ComputePool;
import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.hud.Hud;
import com.shepherdjerred.thestorm.core.schedule.Scheduler;
import io.papermc.paper.command.brigadier.Commands;
import io.papermc.paper.plugin.lifecycle.event.LifecycleEventManager;
import java.nio.file.Path;
import java.time.InstantSource;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.logger.slf4j.ComponentLogger;
import org.bukkit.plugin.Plugin;

/**
 * Everything a module needs from the runtime. Time and randomness are injected so module logic
 * stays deterministic under test.
 *
 * @param plugin the owning plugin, for registering listeners
 * @param lifecycle Paper's lifecycle manager, for registering Brigadier commands
 * @param scheduler the main-thread scheduler port
 * @param compute the bounded off-main-thread pool for CPU work; results come back through {@code
 *     scheduler.mainThread()}
 * @param database shared storage
 * @param services the ports modules publish to each other
 * @param dataDirectory the plugin data folder
 * @param time the current instant (no time zone: modules format times for display themselves)
 * @param random randomness for drops, chances and rotations
 * @param logger the module logger
 * @param analytics typed, non-blocking product instrumentation
 */
public record ModuleContext(
    Plugin plugin,
    LifecycleEventManager<Plugin> lifecycle,
    Scheduler scheduler,
    ComputePool compute,
    StormDatabase database,
    Services services,
    Path dataDirectory,
    InstantSource time,
    RandomGenerator random,
    ComponentLogger logger,
    ProductAnalytics analytics) {
  public ModuleContext {
    if (services.find(com.shepherdjerred.thestorm.core.capture.CaptureInspection.class).isEmpty())
      services.provide(
          com.shepherdjerred.thestorm.core.capture.CaptureInspection.class,
          new com.shepherdjerred.thestorm.core.capture.CaptureInspection());
    // The plugin provides the merged catalog before any module starts; a context built by a test
    // reads the catalogs on its own class path.
    if (services.find(CatalogCommands.class).isEmpty())
      services.provide(
          CatalogCommands.class, CatalogCommands.load(ModuleContext.class.getClassLoader()));
    if (services.find(com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class).isEmpty()) {
      services.provide(
          com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry.class,
          new com.shepherdjerred.thestorm.core.reset.PlayerResetRegistry());
    }
    if (services.find(com.shepherdjerred.thestorm.core.players.NpcNames.class).isEmpty()) {
      services.provide(
          com.shepherdjerred.thestorm.core.players.NpcNames.class,
          new com.shepherdjerred.thestorm.core.players.NpcNames());
    }
    if (services.find(com.shepherdjerred.thestorm.core.settings.SettingsRegistry.class).isEmpty()) {
      services.provide(
          com.shepherdjerred.thestorm.core.settings.SettingsRegistry.class,
          com.shepherdjerred.thestorm.core.settings.SettingsRegistry.bundled(
              scheduler.mainThread()));
    }
    if (services.find(com.shepherdjerred.thestorm.core.ui.menu.Menus.class).isEmpty()) {
      services.provide(
          com.shepherdjerred.thestorm.core.ui.menu.Menus.class,
          new com.shepherdjerred.thestorm.core.ui.menu.Menus(plugin, scheduler));
    }
    if (services.find(com.shepherdjerred.thestorm.core.season.ActiveSeasons.class).isEmpty()) {
      services.provide(
          com.shepherdjerred.thestorm.core.season.ActiveSeasons.class,
          new com.shepherdjerred.thestorm.core.season.ActiveSeasons());
    }
    if (services.find(Hud.class).isEmpty()) {
      services.provide(Hud.class, new Hud(plugin, scheduler, time, database));
    }
  }

  public Hud hud() {
    return services.require(Hud.class);
  }

  /** Loads {@code plugins/TheStorm/<fileName>}, which the repository owns. */
  public <T> T loadConfig(String fileName, Class<T> type) {
    return ConfigFiles.load(dataDirectory.resolve(fileName), type);
  }

  /**
   * Wraps Paper's command registrar so every root command takes its description and aliases from
   * the command catalog and gains {@code help} and {@code ?} subcommands.
   */
  public CommandRegistrar commands(Commands registrar) {
    return services.require(CatalogCommands.class).on(registrar);
  }
}
