package com.shepherdjerred.thestorm.essentials.testing;

import com.shepherdjerred.thestorm.core.commands.CatalogCommands;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.players.SqlPlayerDirectory;
import com.shepherdjerred.thestorm.core.protection.Protection;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.core.world.WorldExits;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.essentials.EssentialsModule;
import com.shepherdjerred.thestorm.essentials.app.ModerationService;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.plugin.PluginDescriptionFile;
import org.bukkit.plugin.java.JavaPlugin;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * The essentials module enabled on a MockBukkit server: the shipped essentials.yml with the spawn
 * moved onto MockBukkit's flat world (grass up to y 4), no warmup and no request interval; a temp
 * SQLite database; the given wallets and an allow-all protection.
 */
public final class PaperHarness implements AutoCloseable {

  /** The shipped config, relative to this module's project directory. */
  static final Path SHIPPED = Path.of("../../../server/owned/plugins/TheStorm/essentials.yml");

  private static Consumer<JavaPlugin> enabling = plugin -> {};

  /** A plugin whose enable runs the harness, so lifecycle registration is allowed. */
  public static class HarnessPlugin extends JavaPlugin {
    @Override
    public void onEnable() {
      enabling.accept(this);
    }
  }

  public final ServerMock server;
  public final StormDatabase database;
  public final Services services = new Services();

  /** Worlds the test seals; no teleport may leave or enter them. */
  public final SealedWorlds sealed = new SealedWorlds();

  /** Ways out of sealed worlds the test registers. */
  public final WorldExits exits = new WorldExits();

  /** Core's player directory, which names offline players on staff surfaces. */
  public final SqlPlayerDirectory players;

  public final FakeClock clock = FakeClock.at("2026-09-25T12:00:00Z");

  /** The plugin's counters, as dist provides them. */
  public final com.shepherdjerred.thestorm.core.metrics.GameMetrics metrics =
      new com.shepherdjerred.thestorm.core.metrics.GameMetrics();

  private PaperHarness(ServerMock server, StormDatabase database) {
    this.server = server;
    this.database = database;
    this.players = new SqlPlayerDirectory(database);
  }

  public static PaperHarness start(Path directory, Wallets wallets) {
    return start(directory, wallets, services -> {});
  }

  private static final class SavedMarkers
      implements com.shepherdjerred.thestorm.core.snapshot.SavedPlayerData {
    private final java.util.Map<java.util.UUID, java.util.Map<org.bukkit.NamespacedKey, String>>
        saved = new java.util.HashMap<>();

    @Override
    public boolean available() {
      return true;
    }

    @Override
    public java.util.concurrent.CompletableFuture<Void> save(org.bukkit.entity.Player player) {
      var markers = new java.util.HashMap<org.bukkit.NamespacedKey, String>();
      var data = player.getPersistentDataContainer();
      for (var key : data.getKeys()) {
        if (data.has(key, org.bukkit.persistence.PersistentDataType.STRING)) {
          var token = data.get(key, org.bukkit.persistence.PersistentDataType.STRING);
          if (token != null) markers.put(key, token);
        }
      }
      saved.put(player.getUniqueId(), markers);
      return java.util.concurrent.CompletableFuture.completedFuture(null);
    }

    @Override
    public java.util.concurrent.CompletableFuture<java.util.Optional<String>> marker(
        java.util.UUID owner, org.bukkit.NamespacedKey key) {
      return java.util.concurrent.CompletableFuture.completedFuture(
          java.util.Optional.ofNullable(saved.getOrDefault(owner, java.util.Map.of()).get(key)));
    }
  }

  /** {@link #start(Path, Wallets)}, with {@code extra} services provided before the module. */
  public static PaperHarness start(Path directory, Wallets wallets, Consumer<Services> extra) {
    var server = MockBukkit.mock();
    try {
      Files.createDirectories(directory.resolve("players/data"));
    } catch (IOException failure) {
      throw new UncheckedIOException(failure);
    }
    server.addSimpleWorld("world");
    server.getWorld("world").loadChunk(0, 0);
    writeConfig(directory);
    var database = StormDatabase.open(directory.resolve("t.db"));
    var harness = new PaperHarness(server, database);
    var services = harness.services;
    services.provide(
        CatalogCommands.class, CatalogCommands.load(PaperHarness.class.getClassLoader()));
    services.provide(Wallets.class, wallets);
    services.provide(
        com.shepherdjerred.thestorm.economy.app.EarningTips.class,
        new com.shepherdjerred.thestorm.economy.app.EarningTips(harness.clock));
    services.provide(com.shepherdjerred.thestorm.core.metrics.GameMetrics.class, harness.metrics);
    database.migrate("core", SqlPlayerDirectory.class.getClassLoader());
    services.provide(PlayerDirectory.class, harness.players);
    services.provide(Protection.class, new AllowAllProtection());
    services.provide(
        com.shepherdjerred.thestorm.core.players.VisitPass.class,
        new com.shepherdjerred.thestorm.core.players.VisitPasses());
    services.provide(
        com.shepherdjerred.thestorm.core.world.TravelIntents.class,
        new com.shepherdjerred.thestorm.core.world.TravelIntents(java.time.InstantSource.system()));
    services.provide(SealedWorlds.class, harness.sealed);
    services.provide(
        com.shepherdjerred.thestorm.core.snapshot.SavedPlayerData.class, new SavedMarkers());
    services.provide(WorldExits.class, harness.exits);
    services.provide(
        com.shepherdjerred.thestorm.core.world.WorldEntry.class,
        new com.shepherdjerred.thestorm.core.world.WorldEntry());
    services.provide(
        com.shepherdjerred.thestorm.core.world.SpawnArrivals.class,
        new com.shepherdjerred.thestorm.core.world.SpawnArrivals() {
          @Override
          public int radius() {
            return 32;
          }

          @Override
          public boolean contains(org.bukkit.Location location) {
            return false;
          }
        });
    services.provide(
        com.shepherdjerred.thestorm.core.expansion.ExpansionSettings.class,
        new com.shepherdjerred.thestorm.core.expansion.ExpansionSettings(
            2000, 10, 100, 64, 32, 16, 30));
    services.provide(
        com.shepherdjerred.thestorm.core.expansion.ManagedGameplay.class,
        new com.shepherdjerred.thestorm.core.expansion.ManagedGameplay(
            (key, actor) ->
                java.util.concurrent.CompletableFuture.completedFuture(
                    !key.equals(com.shepherdjerred.thestorm.core.expansion.ManagedGameplay.IP)),
            () -> {}));
    extra.accept(services);
    enabling =
        plugin -> {
          services.provide(
              com.shepherdjerred.thestorm.core.players.PlayerVisibilityControl.class,
              new com.shepherdjerred.thestorm.core.players.PlayerVisibilityControl(plugin));
          new EssentialsModule(_ -> directory)
              .enable(
                  new ModuleContext(
                      plugin,
                      plugin.getLifecycleManager(),
                      new PaperScheduler(plugin),
                      new DirectComputePool(),
                      database,
                      services,
                      directory,
                      harness.clock,
                      RandomGenerator.getDefault(),
                      plugin.getComponentLogger(),
                      com.shepherdjerred.thestorm.core.analytics.ProductAnalytics.disabled()));
        };
    try {
      MockBukkit.loadWith(
          HarnessPlugin.class,
          new PluginDescriptionFile("TheStorm", "1", HarnessPlugin.class.getName()));
      // MockBukkit fires real pre-login events when tests add players. Wait for
      // the ban-list replay so a startup refusal cannot masquerade as a ban kick.
      var moderation = services.require(ModerationService.class);
      harness.until(() -> moderation.loaded().isDone());
      moderation.loaded().join();
      var staff = services.require(com.shepherdjerred.thestorm.essentials.app.StaffState.class);
      harness.until(() -> staff.ready());
    } catch (RuntimeException e) {
      harness.close();
      throw e;
    }
    return harness;
  }

  private static void writeConfig(Path directory) {
    try {
      var yaml =
          Files.readString(SHIPPED)
              .replace("  x: 68.5\n", "  x: 0.5\n")
              .replace("  y: 69.0\n", "  y: 5.0\n")
              .replace("  z: 66.5\n", "  z: 0.5\n")
              .replace("  x: 6.5\n", "  x: 0.5\n")
              .replace("  y: 73.0\n", "  y: 5.0\n")
              .replace("  z: 118.5\n", "  z: 0.5\n")
              .replace("warmup: PT3S", "warmup: PT0S")
              .replace("tpaInterval: PT10S", "tpaInterval: PT0S")
              // MockBukkit's written-book mock cannot measure styled pages; plain text works.
              .replaceAll("<[^>\\n]+>", "");
      Files.writeString(directory.resolve("essentials.yml"), yaml);
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
  }

  /** Runs server ticks until {@code condition} holds, failing after five seconds. */
  public void until(BooleanSupplier condition) {
    var deadline = System.nanoTime() + Duration.ofSeconds(30).toNanos();
    while (!condition.getAsBoolean()) {
      if (System.nanoTime() > deadline) {
        throw new AssertionError("condition not met within 30s");
      }
      server.getScheduler().performOneTick();
      Thread.onSpinWait();
    }
  }

  /** Every message {@code player} has been sent since the last call, as plain text. */
  public static List<String> messages(PlayerMock player) {
    var out = new ArrayList<String>();
    for (var message = player.nextComponentMessage();
        message != null;
        message = player.nextComponentMessage()) {
      out.add(PlainTextComponentSerializer.plainText().serialize(message));
    }
    return out;
  }

  /** Runs ticks until {@code player} has been sent a message containing {@code text}. */
  public List<String> awaitMessage(PlayerMock player, String text) {
    var seen = new ArrayList<String>();
    until(() -> {
      seen.addAll(messages(player));
      return seen.stream().anyMatch(message -> message.contains(text));
    });
    return seen;
  }

  @Override
  public void close() {
    MockBukkit.unmock();
    database.close();
  }
}
