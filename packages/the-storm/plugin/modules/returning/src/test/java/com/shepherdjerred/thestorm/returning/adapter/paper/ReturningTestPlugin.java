package com.shepherdjerred.thestorm.returning.adapter.paper;

import com.shepherdjerred.thestorm.core.analytics.ProductAnalytics;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.expansion.ExpansionSettings;
import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.mail.app.Letters;
import com.shepherdjerred.thestorm.returning.ReturningModule;
import com.shepherdjerred.thestorm.returning.adapter.db.JooqWelcomes;
import com.shepherdjerred.thestorm.returning.app.Welcomes;
import com.shepherdjerred.thestorm.towns.app.HeritageRead;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.random.RandomGenerator;
import org.bukkit.plugin.java.JavaPlugin;
import org.jspecify.annotations.Nullable;

/**
 * A stand-in for the real plugin that enables the real {@link ReturningModule} with the bundled
 * roster, the shipped returning.yml, a real SQLite store, a fake player directory, and in-memory
 * mail, towns and flags (every flag on unless a test turns it off). Not final: MockBukkit
 * subclasses plugins.
 */
public class ReturningTestPlugin extends JavaPlugin {

  static final Instant NOW = Instant.parse("2026-12-09T12:00:00Z");

  /** Where the test wants the database; set before MockBukkit loads the plugin. */
  static @Nullable Path directory;

  /** The config the server ships, relative to this module's project directory. */
  static final Path SHIPPED_CONFIG =
      Path.of("../../../server/owned/plugins/TheStorm/returning.yml");

  final FakePlayerDirectory players = new FakePlayerDirectory();
  final WelcomeFakes.PostedLetters letters = new WelcomeFakes.PostedLetters();
  final WelcomeFakes.Towns towns = new WelcomeFakes.Towns();
  final Map<String, Boolean> flags = new ConcurrentHashMap<>();
  final Services services = new Services();
  private final ReturningModule module = new ReturningModule();
  private @Nullable StormDatabase database;

  @Override
  public void onEnable() {
    var folder = Objects.requireNonNull(ReturningTestPlugin.directory, "directory");
    var opened = StormDatabase.open(folder.resolve("returning.db"));
    database = opened;
    services.provide(PlayerDirectory.class, players);
    services.provide(Letters.class, letters);
    services.provide(HeritageRead.class, towns);
    services.provide(ExpansionSettings.class, new ExpansionSettings(2000, 10, 100, 64, 32, 16, 30));
    services.provide(
        ManagedGameplay.class,
        new ManagedGameplay(
            (key, actor) -> CompletableFuture.completedFuture(flags.getOrDefault(key, true)),
            () -> {}));
    try {
      Files.copy(SHIPPED_CONFIG, folder.resolve("returning.yml"));
    } catch (IOException failure) {
      throw new UncheckedIOException(failure);
    }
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

  /** The welcome store over the plugin's database. */
  Welcomes welcomes() {
    return new JooqWelcomes(Objects.requireNonNull(database, "database"));
  }

  @Override
  public void onDisable() {
    module.disable();
    if (database != null) {
      database.close();
    }
  }
}
