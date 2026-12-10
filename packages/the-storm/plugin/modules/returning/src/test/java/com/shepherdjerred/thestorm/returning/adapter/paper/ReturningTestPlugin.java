package com.shepherdjerred.thestorm.returning.adapter.paper;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.returning.ReturningModule;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.Objects;
import java.util.random.RandomGenerator;
import org.bukkit.plugin.java.JavaPlugin;
import org.jspecify.annotations.Nullable;

/**
 * A stand-in for the real plugin that enables the real {@link ReturningModule} with the bundled
 * roster, a real SQLite store and a fake player directory. Not final: MockBukkit subclasses
 * plugins.
 */
public class ReturningTestPlugin extends JavaPlugin {

  static final Instant NOW = Instant.parse("2026-12-09T12:00:00Z");

  /** Where the test wants the database; set before MockBukkit loads the plugin. */
  static @Nullable Path directory;

  final FakePlayerDirectory players = new FakePlayerDirectory();
  final Services services = new Services();
  private final ReturningModule module = new ReturningModule();
  private @Nullable StormDatabase database;

  @Override
  public void onEnable() {
    var folder = Objects.requireNonNull(ReturningTestPlugin.directory, "directory");
    var opened = StormDatabase.open(folder.resolve("returning.db"));
    database = opened;
    services.provide(PlayerDirectory.class, players);
    module.enable(
        new ModuleContext(
            this,
            getLifecycleManager(),
            new PaperScheduler(this),
            new DirectComputePool(),
            opened,
            services,
            folder,
            InstantSource.fixed(NOW),
            RandomGenerator.getDefault(),
            getComponentLogger(),
            ProductAnalytics.disabled()));
  }

  @Override
  public void onDisable() {
    module.disable();
    if (database != null) {
      database.close();
    }
  }
}
