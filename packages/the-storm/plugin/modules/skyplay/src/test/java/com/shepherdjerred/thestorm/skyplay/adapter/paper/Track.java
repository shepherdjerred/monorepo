package com.shepherdjerred.thestorm.skyplay.adapter.paper;

import com.shepherdjerred.thestorm.core.config.ConfigFiles;
import com.shepherdjerred.thestorm.core.flight.FlightChecks;
import com.shepherdjerred.thestorm.core.hud.ActionBarChannel;
import com.shepherdjerred.thestorm.core.players.PlayerNames;
import com.shepherdjerred.thestorm.core.schedule.PaperScheduler;
import com.shepherdjerred.thestorm.core.snapshot.RestoreMarker;
import com.shepherdjerred.thestorm.core.snapshot.SavedPlayerData;
import com.shepherdjerred.thestorm.core.snapshot.Snapshot;
import com.shepherdjerred.thestorm.core.snapshot.SnapshotKeeper;
import com.shepherdjerred.thestorm.core.snapshot.SnapshotStore;
import com.shepherdjerred.thestorm.core.ui.menu.Menus;
import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.skyplay.app.BestTimeStore;
import com.shepherdjerred.thestorm.skyplay.domain.SkyplayConfig;
import com.shepherdjerred.thestorm.skyplay.domain.race.BestTime;
import com.shepherdjerred.thestorm.skyplay.domain.race.Course;
import com.shepherdjerred.thestorm.skyplay.domain.race.RacesConfig;
import java.nio.file.Path;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.function.Function;
import java.util.stream.Collectors;
import net.kyori.adventure.text.Component;
import org.bukkit.NamespacedKey;
import org.bukkit.WorldCreator;
import org.bukkit.entity.Player;
import org.bukkit.event.HandlerList;
import org.bukkit.persistence.PersistentDataType;
import org.bukkit.plugin.Plugin;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.world.WorldMock;

/** A mock server with the shipped courses, a hand-moved clock and storage that outlives a crash. */
final class Track implements AutoCloseable {

  final ServerMock server = MockBukkit.mock();
  final Plugin plugin = MockBukkit.createMockPlugin("TheStorm");
  final WorldMock skylands = new Sky();
  final RacesConfig config =
      ConfigFiles.load(
              Path.of("../../../server/owned/plugins/TheStorm/skyplay.json"), SkyplayConfig.class)
          .races();
  final Course course = config.courses().getFirst();
  final Belongings belongings = new Belongings();
  final Times times = new Times();
  final Files files = new Files();
  final ChunkTickets tickets = new ChunkTickets(plugin);
  Instant now = Instant.parse("2027-01-01T12:00:00Z");
  Optional<String> closed = Optional.empty();
  final WorldEntry entry = new WorldEntry();
  Running running = start();

  {
    server.addWorld(skylands);
    entry.restrict(
        "skylands", _ -> closed.map(why -> new WorldEntry.Refusal(Component.text(why), true)));
  }

  /** A mock world with the chunk tickets MockBukkit leaves out. */
  static final class Sky extends WorldMock {
    Sky() {
      super(new WorldCreator("skylands"));
    }

    @Override
    public boolean addPluginChunkTicket(int x, int z, Plugin plugin) {
      return true;
    }

    @Override
    public boolean removePluginChunkTicket(int x, int z, Plugin plugin) {
      return true;
    }
  }

  /** One life of the plugin. */
  record Running(Races races, Standings standings, RaceDesk desk, RaceBoards boards) {}

  private Running start() {
    var main = new PaperScheduler(plugin);
    var standings =
        new Standings(
            config.courses(),
            new Standings.Sources(
                times, new Names(), main.mainThread(), plugin.getComponentLogger()));
    var keeper =
        new SnapshotKeeper(
            new SnapshotKeeper.Parts(
                plugin,
                main,
                () -> now,
                belongings,
                new RestoreMarker(plugin, "skyplay_restored_snapshot"),
                files));
    var races =
        new Races(
            new Races.Host(plugin, () -> now, new ActionBarChannel(() -> now, _ -> true), tickets),
            config.rules(),
            new Races.Belongings(keeper, FlightChecks.absent()),
            new Races.Ends(
                player -> RaceAccess.refusal(entry, player, "skylands"), standings::finished));
    var desk = new RaceDesk(config.courses(), races, standings, new Menus(plugin, main));
    var boards = new RaceBoards(config.courses(), standings, desk);
    var exits = new RaceExits(races, main);
    for (var listener : List.of(new RaceGuard(races, config, "skylands"), exits, boards)) {
      server.getPluginManager().registerEvents(listener, plugin);
    }
    exits.load(server.getOnlinePlayers());
    standings.load();
    settle();
    return new Running(races, standings, desk, boards);
  }

  /** The server dies: nothing of this life runs again, and the next one starts from storage. */
  void crash() {
    HandlerList.unregisterAll(plugin);
    server.getScheduler().cancelTasks(plugin);
  }

  void restart() {
    running = start();
  }

  Races races() {
    return running.races();
  }

  /** Long enough for storing, giving back and confirming to follow one another. */
  void settle() {
    server.getScheduler().performTicks(20);
  }

  void pass(Duration time) {
    now = now.plus(time);
    races().tick();
  }

  @Override
  public void close() {
    MockBukkit.unmock();
  }

  static final class Names implements PlayerNames {
    @Override
    public CompletableFuture<Map<UUID, String>> displayNames(Collection<UUID> players) {
      return CompletableFuture.completedFuture(
          players.stream()
              .collect(
                  Collectors.toUnmodifiableMap(Function.identity(), id -> "P" + id.hashCode())));
    }

    @Override
    public CompletableFuture<Map<UUID, String>> accountNames(Collection<UUID> players) {
      return displayNames(players);
    }
  }

  static final class Belongings implements SnapshotStore {
    final Map<UUID, Snapshot> held = new LinkedHashMap<>();
    boolean broken;

    @Override
    public CompletableFuture<Void> save(Snapshot snapshot) {
      if (broken) {
        return CompletableFuture.failedFuture(new IllegalStateException("disk full"));
      }
      held.put(snapshot.player(), snapshot);
      return CompletableFuture.completedFuture(null);
    }

    @Override
    public CompletableFuture<Boolean> markRestored(UUID player, Instant at) {
      return CompletableFuture.completedFuture(held.remove(player) != null);
    }

    @Override
    public CompletableFuture<Void> deleteRestored(UUID player) {
      return CompletableFuture.completedFuture(null);
    }

    @Override
    public CompletableFuture<List<Snapshot>> loadAll() {
      return CompletableFuture.completedFuture(List.copyOf(held.values()));
    }
  }

  static final class Times implements BestTimeStore {
    final List<BestTime> saved = new ArrayList<>();

    @Override
    public CompletableFuture<List<BestTime>> all() {
      return CompletableFuture.completedFuture(List.copyOf(saved));
    }

    @Override
    public CompletableFuture<Void> save(BestTime time) {
      saved.add(time);
      return CompletableFuture.completedFuture(null);
    }

    @Override
    public CompletableFuture<Void> reset(UUID player) {
      saved.removeIf(time -> time.player().equals(player));
      return CompletableFuture.completedFuture(null);
    }
  }

  /** Player files: what a player's data held when it was last saved. */
  static final class Files implements SavedPlayerData {
    private final Map<UUID, Map<NamespacedKey, String>> files = new HashMap<>();

    @Override
    public boolean available() {
      return true;
    }

    @Override
    public CompletableFuture<Void> save(Player player) {
      var data = player.getPersistentDataContainer();
      var file = new HashMap<NamespacedKey, String>();
      for (var key : data.getKeys()) {
        var value = data.get(key, PersistentDataType.STRING);
        if (value != null) {
          file.put(key, value);
        }
      }
      files.put(player.getUniqueId(), file);
      return CompletableFuture.completedFuture(null);
    }

    @Override
    public CompletableFuture<Optional<String>> marker(UUID player, NamespacedKey key) {
      return CompletableFuture.completedFuture(
          Optional.ofNullable(files.getOrDefault(player, Map.of()).get(key)));
    }
  }
}
