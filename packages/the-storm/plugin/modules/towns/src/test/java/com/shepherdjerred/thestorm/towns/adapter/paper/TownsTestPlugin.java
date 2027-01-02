package com.shepherdjerred.thestorm.towns.adapter.paper;

import com.shepherdjerred.thestorm.core.commands.CatalogCommands;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.expansion.ExpansionSettings;
import com.shepherdjerred.thestorm.core.expansion.ManagedGameplay;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.players.KnownPlayer;
import com.shepherdjerred.thestorm.core.players.PlayerDirectory;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.economy.app.Money;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import com.shepherdjerred.thestorm.economy.app.TransactionalPayments;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.towns.TownsModule;
import com.shepherdjerred.thestorm.towns.app.FakeWallets;
import com.shepherdjerred.thestorm.tracks.app.Track;
import com.shepherdjerred.thestorm.tracks.app.TrackLevels;
import com.shepherdjerred.thestorm.tracks.app.TrackSignals;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.time.InstantSource;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.random.RandomGenerator;
import org.bukkit.entity.Player;
import org.bukkit.plugin.java.JavaPlugin;
import org.jspecify.annotations.Nullable;

/**
 * A stand-in for the real plugin that enables only towns, with the shipped {@code towns.yml} plus
 * synthetic admin regions, a database in {@link #directory}, and in-memory stand-ins for the ports
 * towns needs from other modules: wallets, crystal formatting, track levels and the player
 * directory. Not final: MockBukkit subclasses plugins.
 */
public class TownsTestPlugin extends JavaPlugin {

  static final Path SHIPPED_CONFIG = Path.of("../../../server/owned/plugins/TheStorm/towns.yml");
  private static final Path TEST_REGIONS = Path.of("src/test/resources/admin-regions.yml");

  /** The shipped {@code claims.worlds} besides the main world, which every test provisions. */
  public static final java.util.List<String> SHIPPED_CLAIM_WORLDS =
      java.util.List.of("frontier", "map2", "skylands", "wilds", "peaks");

  /** Where the test wants config and the database; set before MockBukkit loads the plugin. */
  static @Nullable Path directory;

  /**
   * A lock limit replacing the shipped {@code locks.maxPerPlayer}, so a test can reach it; null
   * keeps the shipped value. Reset after every test.
   */
  static @Nullable Integer lockLimit;

  /**
   * A heritage catalog replacing {@code src/test/resources/heritage.yml}; null keeps that one.
   * Reset after every test.
   */
  static @Nullable Path heritage;

  /** Skylands buildings to protect, all in the world {@code world}. Reset after every test. */
  static com.shepherdjerred.thestorm.skylands.app.@Nullable SkylandsPlaces places;

  final Services services = new Services();
  final com.shepherdjerred.thestorm.core.metrics.GameMetrics metrics =
      new com.shepherdjerred.thestorm.core.metrics.GameMetrics();
  final com.shepherdjerred.thestorm.core.protection.ProtectionDenials denials =
      new com.shepherdjerred.thestorm.core.protection.ProtectionDenials(metrics);
  final FakeWallets wallets = new FakeWallets();

  /** Worlds the test seals; towns must protect nothing there. */
  final SealedWorlds sealed = new SealedWorlds();

  /** Governor levels by player, as the tracks module would report them. */
  final Map<UUID, Integer> governor = new HashMap<>();

  /** Track purchase signals, as the tracks module would fire them. */
  final TrackSignals trackSignals = new TrackSignals();

  /** Everyone who has "joined", by lowercase name. */
  final Map<String, KnownPlayer> known = new HashMap<>();

  final Map<String, CompletableFuture<Optional<KnownPlayer>>> delayedNames = new HashMap<>();

  private @Nullable StormDatabase database;

  StormDatabase database() {
    return Objects.requireNonNull(database, "database");
  }

  /**
   * Waits for every save already asked for. One thread writes in order, so once an empty write is
   * done, so are the ones before it, and what follows them is queued for the next tick.
   */
  void awaitSaves() {
    database().write(dsl -> 0).orTimeout(30, TimeUnit.SECONDS).join();
  }

  static org.mockbukkit.mockbukkit.world.WorldMock addWorld(
      org.mockbukkit.mockbukkit.ServerMock server, String name) {
    var world = new TicketWorld(name);
    server.addWorld(world);
    return world;
  }

  private static final class TicketWorld extends org.mockbukkit.mockbukkit.world.WorldMock {
    private record Ticket(int x, int z, org.bukkit.plugin.Plugin plugin) {}

    private final java.util.Set<Ticket> tickets = new java.util.HashSet<>();

    TicketWorld(String name) {
      super(org.bukkit.Material.GRASS_BLOCK, 3);
      setName(name);
    }

    @Override
    public boolean addPluginChunkTicket(int x, int z, org.bukkit.plugin.Plugin owner) {
      loadChunk(x, z);
      return tickets.add(new Ticket(x, z, owner));
    }

    @Override
    public boolean removePluginChunkTicket(int x, int z, org.bukkit.plugin.Plugin owner) {
      return tickets.remove(new Ticket(x, z, owner));
    }

    @Override
    public CompletableFuture<org.bukkit.Chunk> getChunkAtAsync(
        int x, int z, boolean gen, boolean isUrgent) {
      return CompletableFuture.completedFuture(getChunkAt(x, z));
    }
  }

  /** Records {@code name} as having joined, for the player directory. */
  void know(UUID id, String name) {
    known.put(name.toLowerCase(Locale.ROOT), new KnownPlayer(id, name, Instant.EPOCH));
  }

  @Override
  public void onEnable() {
    var directory = Objects.requireNonNull(TownsTestPlugin.directory, "directory");
    for (var claimable : SHIPPED_CLAIM_WORLDS) {
      if (getServer().getWorld(claimable) == null) {
        addWorld((org.mockbukkit.mockbukkit.ServerMock) getServer(), claimable);
      }
    }
    try {
      var shipped = Files.readString(SHIPPED_CONFIG);
      if (lockLimit != null) {
        var limited =
            shipped.replaceFirst("(?m)^  maxPerPlayer: \\d+$", "  maxPerPlayer: " + lockLimit);
        if (limited.equals(shipped)) {
          throw new IllegalStateException("shipped towns config has no locks.maxPerPlayer");
        }
        shipped = limited;
      }
      var regions = shipped.indexOf("\nregions:");
      if (regions < 0) {
        throw new IllegalStateException("shipped towns config has no regions section");
      }
      Files.writeString(
          directory.resolve("towns.yml"),
          shipped.substring(0, regions + 1) + Files.readString(TEST_REGIONS));
      Files.writeString(directory.resolve("parcels.yml"), "parcels: []\n");
      Files.copy(
          Objects.requireNonNullElse(heritage, Path.of("src/test/resources/heritage.yml")),
          directory.resolve("heritage.yml"),
          java.nio.file.StandardCopyOption.REPLACE_EXISTING);
      Files.copy(
          Path.of("../../../server/owned/plugins/TheStorm/plot-reconcile.json"),
          directory.resolve("plot-reconcile.json"),
          java.nio.file.StandardCopyOption.REPLACE_EXISTING);
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
    var database = StormDatabase.open(directory.resolve("t.db"));
    this.database = database;
    services.provide(
        CatalogCommands.class, CatalogCommands.load(TownsTestPlugin.class.getClassLoader()));
    services.provide(Wallets.class, wallets);
    services.provide(
        TransactionalPayments.class, (_, transfer) -> wallets.transferOnce(transfer).join());
    services.provide(MoneyFormatter.class, new Formatter());
    services.provide(
        TrackLevels.class,
        new TrackLevels() {
          @Override
          public int level(Player player, Track track) {
            return governor.getOrDefault(player.getUniqueId(), 0);
          }

          @Override
          public boolean isLoaded(UUID player) {
            return true;
          }
        });
    services.provide(TrackSignals.class, trackSignals);
    services.provide(PlayerDirectory.class, new Directory());
    services.provide(
        com.shepherdjerred.thestorm.core.players.VisitPass.class,
        new com.shepherdjerred.thestorm.core.players.VisitPasses());
    if (places != null) {
      services.provide(
          com.shepherdjerred.thestorm.skylands.app.SkylandsWorld.class,
          new com.shepherdjerred.thestorm.skylands.app.SkylandsWorld("world"));
      services.provide(com.shepherdjerred.thestorm.skylands.app.SkylandsPlaces.class, places);
    }
    services.provide(SealedWorlds.class, sealed);
    services.provide(
        com.shepherdjerred.thestorm.core.snapshot.SavedPlayerData.class,
        com.shepherdjerred.thestorm.core.snapshot.SavedPlayerData.UNAVAILABLE);
    services.provide(
        com.shepherdjerred.thestorm.core.world.ChunkTickets.class,
        new com.shepherdjerred.thestorm.core.world.ChunkTickets(this));
    services.provide(com.shepherdjerred.thestorm.core.metrics.GameMetrics.class, metrics);
    services.provide(com.shepherdjerred.thestorm.core.protection.ProtectionDenials.class, denials);
    services.provide(ExpansionSettings.class, new ExpansionSettings(2000, 10, 100, 64, 32, 16, 30));
    services.provide(
        ManagedGameplay.class,
        new ManagedGameplay((key, actor) -> CompletableFuture.completedFuture(false), () -> {}));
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
    new com.shepherdjerred.thestorm.mail.MailModule().enable(context);
    new TownsModule().enable(context);
  }

  @Override
  public void onDisable() {
    if (database != null) {
      database.close();
    }
  }

  private static final class Formatter implements MoneyFormatter {

    @Override
    public String words(Money amount) {
      return amount.amount() + (amount.amount() == 1 ? " crystal" : " crystals");
    }

    @Override
    public String symbol(Money amount) {
      return amount.amount() + " CR";
    }
  }

  private final class Directory implements PlayerDirectory {

    @Override
    public CompletableFuture<Optional<KnownPlayer>> byName(String name) {
      var delayed = delayedNames.get(name.toLowerCase(Locale.ROOT));
      if (delayed != null) {
        return delayed;
      }
      return CompletableFuture.completedFuture(
          Optional.ofNullable(known.get(name.toLowerCase(Locale.ROOT))));
    }

    @Override
    public CompletableFuture<Optional<KnownPlayer>> byId(UUID uuid) {
      return CompletableFuture.completedFuture(
          known.values().stream().filter(player -> player.uuid().equals(uuid)).findFirst());
    }
  }
}
