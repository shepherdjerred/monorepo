package com.shepherdjerred.thestorm.arena;

import com.shepherdjerred.thestorm.arena.adapter.paper.ChunkKeeper;
import com.shepherdjerred.thestorm.arena.adapter.paper.ServerHooks;
import com.shepherdjerred.thestorm.arena.app.ArenaPresence;
import com.shepherdjerred.thestorm.arena.domain.geometry.ChunkPos;
import com.shepherdjerred.thestorm.arena.testing.FakeClock;
import com.shepherdjerred.thestorm.arena.testing.FakeSavedPlayerData;
import com.shepherdjerred.thestorm.arena.testing.FakeWallets;
import com.shepherdjerred.thestorm.arena.testing.Samples;
import com.shepherdjerred.thestorm.core.commands.CatalogCommands;
import com.shepherdjerred.thestorm.core.compute.DirectComputePool;
import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.ModuleContext;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.core.snapshot.SavedPlayerData;
import com.shepherdjerred.thestorm.core.status.PublicGameDirectory;
import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.economy.app.MoneyFormatter;
import com.shepherdjerred.thestorm.economy.app.Wallets;
import com.shepherdjerred.thestorm.messages.adapter.paper.PaperGameAnnouncements;
import com.shepherdjerred.thestorm.messages.adapter.paper.PreferenceStore;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncementRollout;
import com.shepherdjerred.thestorm.messages.app.GameAnnouncements;
import com.shepherdjerred.thestorm.towns.app.ArenaRegions;
import com.shepherdjerred.thestorm.towns.domain.TownsConfig;
import com.shepherdjerred.thestorm.towns.domain.region.RegionIndex;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import java.util.function.BooleanSupplier;
import java.util.function.Consumer;
import java.util.random.RandomGenerator;
import net.kyori.adventure.text.Component;
import net.kyori.adventure.text.serializer.plain.PlainTextComponentSerializer;
import org.bukkit.Chunk;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.World;
import org.bukkit.WorldCreator;
import org.bukkit.event.player.PlayerJoinEvent;
import org.bukkit.inventory.ItemStack;
import org.bukkit.plugin.PluginDescriptionFile;
import org.bukkit.plugin.java.JavaPlugin;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;
import org.mockbukkit.mockbukkit.world.WorldMock;

/**
 * The arena module enabled on a MockBukkit server with the shipped content, a temp SQLite database,
 * fake wallets and a fixed clock (so waves never start on their own: MockBukkit cannot run a live
 * arena mob). The colosseum's loot chests are placed before the module starts.
 */
public final class ArenaHarness implements AutoCloseable {

  /** {@code plugins/TheStorm} as the repository ships it. */
  static final Path SHIPPED = Path.of("../../../server/owned/plugins/TheStorm");

  private static final List<String> FILES =
      List.of(
          "arena.yml",
          "arena/classes.yml",
          "arena/waves.yml",
          "arena/survival.yml",
          "arena/rustworks.yml",
          "arena/arenas/colosseum.yml");

  private static Consumer<JavaPlugin> enabling = plugin -> {};

  /** A plugin whose enable runs the harness, so lifecycle registration is allowed. */
  public static class HarnessPlugin extends JavaPlugin {
    @Override
    public void onEnable() {
      enabling.accept(this);
    }
  }

  /** Chunk tickets are not implemented by MockBukkit; count the calls instead. */
  static final class CountingChunks implements ChunkKeeper {
    int kept;
    int released;

    @Override
    public void keep(World world, List<ChunkPos> chunks) {
      kept += chunks.size();
    }

    @Override
    public void release(World world, List<ChunkPos> chunks) {
      released += chunks.size();
    }
  }

  /** MockBukkit has no async chunk API; complete its chunk load without changing arena code. */
  private static final class ArenaWorldMock extends WorldMock {
    ArenaWorldMock(String name) {
      super(new WorldCreator(name));
    }

    @Override
    public CompletableFuture<Chunk> getChunkAtAsync(
        int x, int z, boolean generate, boolean urgent) {
      loadChunk(x, z);
      return CompletableFuture.completedFuture(getChunkAt(x, z));
    }
  }

  final ServerMock server;
  final World world;
  final RegionIndex regions =
      new RegionIndex(ConfigFiles.load(SHIPPED.resolve("towns.yml"), TownsConfig.class).regions());
  final StormDatabase database;
  final FakeClock clock = new FakeClock(Samples.T0);
  final FakeWallets wallets = new FakeWallets();
  final CountingChunks chunks = new CountingChunks();
  final Services services = new Services();
  final FakeSavedPlayerData saved = new FakeSavedPlayerData();

  /** Whether the messages module's real game announcements are provided, with the flag on. */
  boolean announceGames;

  private ArenaHarness(ServerMock server, World world, StormDatabase database) {
    this.server = server;
    this.world = world;
    this.database = database;
    seedCourts(world, new ArenaRegions(regions));
  }

  /** Starts a server and database; {@link #enable} starts the module. */
  static ArenaHarness prepare(Path directory) {
    var server = MockBukkit.mock();
    var world = new ArenaWorldMock("world");
    server.addWorld(world);
    copyShipped(directory);
    for (var chest :
        List.of(
            new int[] {1002, 61, 1058}, new int[] {1058, 61, 1002}, new int[] {1058, 61, 1058})) {
      world.getBlockAt(chest[0], chest[1], chest[2]).setType(Material.CHEST);
    }
    var database = StormDatabase.open(directory.resolve("t.db"));
    database.migrate("arena", ArenaHarness.class.getClassLoader());
    return new ArenaHarness(server, world, database);
  }

  private static void seedCourts(World world, ArenaRegions courts) {
    for (var id : List.of("the-pit", "copper-gulch", "fort-ember")) {
      var region = courts.require(id);
      var x = (region.min().x() + region.max().x()) / 2;
      var z = (region.min().z() + region.max().z()) / 2;
      var y = region.min().y() + 6;
      world.getBlockAt(x, y, z).setType(Material.GOLD_BLOCK);
      for (var sx : List.of(x - 6, x + 6))
        for (var sz : List.of(region.min().z() + 3, region.max().z() - 3))
          world.getBlockAt(sx, y + 5, sz).setType(Material.DARK_OAK_LOG);
      for (var sz : List.of(z - 3, z, z + 3)) {
        world.getBlockAt(region.min().x() + 8, y, sz).setType(Material.RED_CONCRETE);
        world.getBlockAt(region.max().x() - 8, y, sz).setType(Material.BLUE_CONCRETE);
      }
    }
  }

  /** Enables the arena module as the plugin's only module. */
  ArenaHarness enable(Path directory) {
    services.provide(
        com.shepherdjerred.thestorm.core.world.BlockChanges.class,
        new com.shepherdjerred.thestorm.core.world.AuditedBlockChanges(_ -> {}));
    services.provide(
        CatalogCommands.class, CatalogCommands.load(ArenaHarness.class.getClassLoader()));
    services.provide(Wallets.class, wallets);
    services.provide(MoneyFormatter.class, wallets);
    services.provide(PublicGameDirectory.class, new PublicGameDirectory());
    services.provide(SavedPlayerData.class, saved);
    services.provide(SealedWorlds.class, new SealedWorlds());
    services.provide(ArenaRegions.class, new ArenaRegions(regions));
    enabling =
        plugin -> {
          services.provide(
              com.shepherdjerred.thestorm.core.hud.Hud.class,
              new com.shepherdjerred.thestorm.core.hud.Hud(
                  plugin, new PaperScheduler(plugin), clock, database));
          if (announceGames) {
            services.provide(
                GameAnnouncements.class,
                new PaperGameAnnouncements(
                    new PaperGameAnnouncements.Audience(
                        plugin.getServer(),
                        new PreferenceStore(plugin),
                        new PaperScheduler(plugin),
                        clock),
                    GameAnnouncementRollout.fixed(true),
                    plugin.getComponentLogger()));
          }
          new ArenaModule(context -> new ServerHooks(chunks))
              .enable(
                  new ModuleContext(
                      plugin,
                      plugin.getLifecycleManager(),
                      new PaperScheduler(plugin),
                      new DirectComputePool(),
                      database,
                      services,
                      directory,
                      clock,
                      RandomGenerator.of("L64X128MixRandom"),
                      plugin.getComponentLogger(),
                      com.shepherdjerred.thestorm.core.analytics.ProductAnalytics.disabled()));
        };
    try {
      MockBukkit.loadWith(
          HarnessPlugin.class,
          new PluginDescriptionFile("TheStorm", "1", HarnessPlugin.class.getName()));
    } catch (RuntimeException e) {
      close();
      throw e;
    }
    until(() -> chunks.kept > 0 && chunks.released == chunks.kept);
    return this;
  }

  static ArenaHarness start(Path directory) {
    return prepare(directory).enable(directory);
  }

  PlayerMock survivalPlayer(String name) {
    var player = server.addPlayer(name);
    player.teleport(new Location(world, 50.5, 70, -20.5));
    player.getInventory().addItem(ItemStack.of(Material.DIAMOND, 5));
    return player;
  }

  static int diamonds(PlayerMock player) {
    return player.getInventory().all(Material.DIAMOND).values().stream()
        .mapToInt(ItemStack::getAmount)
        .sum();
  }

  ArenaPresence presence() {
    return services.require(ArenaPresence.class);
  }

  /** Runs the join command until the arena accepts the player and begins storing their snapshot. */
  void startJoining(PlayerMock player) {
    until(() -> {
      player.performCommand("arena join colosseum");
      return presence().arenaOf(player.getUniqueId()).isPresent();
    });
  }

  boolean inLobby(PlayerMock player) {
    var at = player.getLocation();
    return presence().arenaOf(player.getUniqueId()).isPresent()
        && at.getX() == 1010.5
        && at.getZ() == 1010.5;
  }

  void enterLobby(PlayerMock player) {
    startJoining(player);
    until(() -> inLobby(player));
  }

  /** Simulates a new login after Paper saved player data; MockBukkit does not persist NBT. */
  void rejoinAfterSave(PlayerMock player) {
    server.getPluginManager().callEvent(new PlayerJoinEvent(player, Component.empty()));
  }

  private static void copyShipped(Path directory) {
    try {
      for (var file : FILES) {
        var target = directory.resolve(file);
        Files.createDirectories(target.getParent());
        var source =
            file.equals("arena/arenas/colosseum.yml")
                ? Path.of("src/test/resources/colosseum.yml")
                : SHIPPED.resolve(file);
        Files.copy(source, target);
        if (file.equals("arena/survival.yml") || file.equals("arena/rustworks.yml")) {
          // Native Paper tests own survival geometry; this fixture covers legacy lifecycle.
          Files.writeString(
              target, Files.readString(target).replace("enabled: true", "enabled: false"));
        }
      }
    } catch (IOException e) {
      throw new UncheckedIOException(e);
    }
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

  /** Every message {@code player} has been sent since the last call, as plain text. */
  static List<String> messages(PlayerMock player) {
    var out = new ArrayList<String>();
    for (var message = player.nextComponentMessage();
        message != null;
        message = player.nextComponentMessage()) {
      out.add(PlainTextComponentSerializer.plainText().serialize(message));
    }
    return out;
  }

  @Override
  public void close() {
    MockBukkit.unmock();
    database.close();
  }
}
