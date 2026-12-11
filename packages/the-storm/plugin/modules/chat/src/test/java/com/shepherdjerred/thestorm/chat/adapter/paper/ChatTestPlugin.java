package com.shepherdjerred.thestorm.chat.adapter.paper;

import com.shepherdjerred.thestorm.chat.ChatModule;
import com.shepherdjerred.thestorm.core.commands.CatalogCommands;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.players.SqlPlayerDirectory;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.InstantSource;
import java.util.Objects;
import java.util.concurrent.CompletableFuture;
import java.util.random.RandomGenerator;
import org.bukkit.plugin.java.JavaPlugin;
import org.jspecify.annotations.Nullable;

/**
 * A stand-in for the real plugin that enables only chat, with the shipped {@code chat.yml} and a
 * database in {@link #directory}. Not final: MockBukkit subclasses plugins.
 */
public class ChatTestPlugin extends JavaPlugin {

  static final Path SHIPPED_CONFIG = Path.of("../../../server/owned/plugins/TheStorm/chat.yml");

  /** Where the test wants config and the database; set before MockBukkit loads the plugin. */
  static @Nullable Path directory;

  final Services services = new Services();
  private @Nullable SqlPlayerDirectory players;
  private @Nullable StormDatabase database;

  SqlPlayerDirectory players() {
    return Objects.requireNonNull(players, "player directory");
  }

  @Override
  public void onEnable() {
    var directory = Objects.requireNonNull(ChatTestPlugin.directory, "directory");
    try {
      Files.copy(SHIPPED_CONFIG, directory.resolve("chat.yml"));
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
    var database = StormDatabase.open(directory.resolve("t.db"));
    this.database = database;
    database.migrate("core", SqlPlayerDirectory.class.getClassLoader());
    players = new SqlPlayerDirectory(database);
    services.provide(
        CatalogCommands.class, CatalogCommands.load(ChatTestPlugin.class.getClassLoader()));
    services.provide(PlayerDirectory.class, players);
    services.provide(
        ManagedGameplay.class,
        new ManagedGameplay((key, actor) -> CompletableFuture.completedFuture(true), () -> {}));
    var context =
        new ModuleContext(
            this,
            getLifecycleManager(),
            new PaperScheduler(this),
            new DirectComputePool(),
            database,
            services,
            directory,
            InstantSource.system(),
            RandomGenerator.getDefault(),
            getComponentLogger(),
            com.shepherdjerred.thestorm.core.analytics.ProductAnalytics.disabled());
    new ChatModule().enable(context);
  }

  @Override
  public void onDisable() {
    if (database != null) {
      database.close();
    }
  }
}
