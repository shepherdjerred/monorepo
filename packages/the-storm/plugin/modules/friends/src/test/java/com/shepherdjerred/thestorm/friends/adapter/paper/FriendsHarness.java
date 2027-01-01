package com.shepherdjerred.thestorm.friends.adapter.paper;

import com.shepherdjerred.thestorm.core.commands.CatalogCommands;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.FriendAccess;
import com.shepherdjerred.thestorm.core.players.Friends;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.players.SqlPlayerDirectory;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.friends.FriendsModule;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.time.InstantSource;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.plugin.PluginDescriptionFile;
import org.bukkit.plugin.java.JavaPlugin;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * The friends module enabled on a MockBukkit server with the shipped friends.yml, a temporary
 * SQLite database and core's SQL player directory.
 */
final class FriendsHarness implements AutoCloseable {

  static final Path SHIPPED = Path.of("../../../server/owned/plugins/TheStorm/friends.yml");

  private static Consumer<JavaPlugin> enabling = plugin -> {};

  /** A plugin whose enable runs the harness, so lifecycle registration is allowed. */
  public static class HarnessPlugin extends JavaPlugin {
    @Override
    public void onEnable() {
      enabling.accept(this);
    }
  }

  final ServerMock server;
  final StormDatabase database;
  final SqlPlayerDirectory directory;
  final Services services = new Services();

  private FriendsHarness(ServerMock server, StormDatabase database) {
    this.server = server;
    this.database = database;
    this.directory = new SqlPlayerDirectory(database);
  }

  static FriendsHarness start(Path directory) {
    var server = MockBukkit.mock();
    server.addSimpleWorld("world");
    try {
      Files.copy(SHIPPED, directory.resolve("friends.yml"));
    } catch (IOException failure) {
      throw new UncheckedIOException(failure);
    }
    var database = StormDatabase.open(directory.resolve("t.db"));
    database.migrate("core", FriendsHarness.class.getClassLoader());
    var harness = new FriendsHarness(server, database);
    harness.services.provide(
        CatalogCommands.class, CatalogCommands.load(FriendsHarness.class.getClassLoader()));
    harness.services.provide(PlayerDirectory.class, harness.directory);
    harness.services.provide(FriendAccess.class, FriendAccess.DISABLED);
    enabling =
        plugin ->
            new FriendsModule()
                .enable(
                    new ModuleContext(
                        plugin,
                        plugin.getLifecycleManager(),
                        new PaperScheduler(plugin),
                        new DirectComputePool(),
                        database,
                        harness.services,
                        directory,
                        InstantSource.fixed(Instant.parse("2026-12-09T12:00:00Z")),
                        RandomGenerator.getDefault(),
                        plugin.getComponentLogger(),
                        com.shepherdjerred.thestorm.core.analytics.ProductAnalytics.disabled()));
    try {
      MockBukkit.loadWith(
          HarnessPlugin.class,
          new PluginDescriptionFile("TheStorm", "1", HarnessPlugin.class.getName()));
    } catch (RuntimeException e) {
      harness.close();
      throw e;
    }
    return harness;
  }

  Friends friends() {
    return services.require(Friends.class);
  }

  /** A player who joins now; the directory records them as it does on a real join. */
  PlayerMock join(String name) {
    return join(new PlayerMock(server, name, UUID.randomUUID()));
  }

  PlayerMock join(PlayerMock player) {
    directory
        .recordJoin(player.getUniqueId(), player.getName(), Instant.parse("2026-12-01T00:00:00Z"))
        .join();
    server.addPlayer(player);
    return player;
  }

  /** A player who has played before but is not online. */
  UUID offline(String name) {
    var id = UUID.randomUUID();
    directory.recordJoin(id, name, Instant.parse("2026-11-01T00:00:00Z")).join();
    return id;
  }

  /** Runs server ticks until {@code condition} holds, failing after five seconds. */
  void until(BooleanSupplier condition) {
    var deadline = System.nanoTime() + Duration.ofSeconds(30).toNanos();
    while (!condition.getAsBoolean()) {
      if (System.nanoTime() > deadline) {
        throw new AssertionError("condition not met within 30s");
      }
      server.getScheduler().performOneTick();
      Thread.onSpinWait();
    }
  }

  /** Runs {@code command} as {@code player} and ticks until its directory lookup has answered. */
  List<String> run(PlayerMock player, String command, String expected) {
    player.performCommand(command);
    var seen = new ArrayList<String>();
    until(() -> {
      seen.addAll(messages(player));
      return seen.stream().anyMatch(message -> message.contains(expected));
    });
    return seen;
  }

  /** Every message {@code player} has been sent since the last call, as plain text. */
  static List<String> messages(PlayerMock player) {
    var out = new ArrayList<String>();
    for (var message = player.nextComponentMessage();
        message != null;
        message = player.nextComponentMessage()) {
      out.add(plain(message));
    }
    return out;
  }

  static String plain(Component component) {
    return PlainTextComponentSerializer.plainText().serialize(component);
  }

  @Override
  public void close() {
    MockBukkit.unmock();
    database.close();
  }
}
