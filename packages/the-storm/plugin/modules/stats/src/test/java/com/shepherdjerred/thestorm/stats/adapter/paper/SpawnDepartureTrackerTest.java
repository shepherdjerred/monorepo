package com.shepherdjerred.thestorm.stats.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.db.StormDatabase;
import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.world.SpawnTown;
import com.shepherdjerred.thestorm.stats.adapter.db.JooqStatsStore;
import com.shepherdjerred.thestorm.stats.app.StatsStore;
import com.shepherdjerred.thestorm.stats.domain.GeoIpDatabase;
import java.nio.file.Path;
import java.time.Instant;
import java.util.Objects;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicReference;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.entity.Player;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.slf4j.LoggerFactory;

final class SpawnDepartureTrackerTest {

  /** Spawn Town here is |x| <= 100 in {@code world}. */
  private static final SpawnTown SPAWN_TOWN =
      location -> {
        var world = location.getWorld();
        return world != null
            && world.getName().equals("world")
            && Math.abs(location.getBlockX()) <= 100;
      };

  private static final Instant START = Instant.parse("2026-12-01T12:00:00Z");

  @TempDir Path tempDir;

  private ServerMock server;
  private StormDatabase database;
  private StatsStore store;
  private SpawnDepartureTracker tracker;
  private final AtomicReference<Instant> clock = new AtomicReference<>(START);

  @BeforeEach
  void setUp() {
    server = MockBukkit.mock();
    for (var name : new String[] {"world", "frontier", "arena", "rwf_lobby", "creative"}) {
      server.addSimpleWorld(name);
    }
    database = StormDatabase.open(tempDir.resolve("departures.db"));
    database.migrate("stats", JooqStatsStore.class.getClassLoader());
    store = new JooqStatsStore(database);
    var reader =
        new PlayerStateReader(
            server, StatsPaperPorts.discover(new Services()), clock::get, GeoIpDatabase.empty());
    tracker =
        new SpawnDepartureTracker(
            new SpawnDepartureTracker.Dependencies(
                server,
                SPAWN_TOWN,
                reader,
                store,
                Runnable::run,
                LoggerFactory.getLogger(SpawnDepartureTrackerTest.class)));
  }

  @AfterEach
  void tearDown() {
    database.close();
    MockBukkit.unmock();
  }

  @Test
  void recordsTheFirstSurvivalSightingOutsideSpawnTownOnce() throws Exception {
    var alice = server.addPlayer("Alice");
    moveTo(alice, "world", 0);
    tracker.track(alice).get();
    assertThat(tracker.awaitingDeparture(alice.getUniqueId())).isTrue();
    assertThat(journey(alice)).contains(new StatsStore.Journey(null));

    tracker.checkAsync().get();
    assertThat(journey(alice)).contains(new StatsStore.Journey(null));

    // Minigames and creative never count, even far from Spawn Town.
    for (var world : new String[] {"arena", "rwf_lobby", "creative"}) {
      moveTo(alice, world, 5_000);
      tracker.checkAsync().get();
      assertThat(journey(alice)).as(world).contains(new StatsStore.Journey(null));
    }
    moveTo(alice, "world", 5_000);
    alice.setGameMode(GameMode.CREATIVE);
    tracker.checkAsync().get();
    assertThat(journey(alice)).contains(new StatsStore.Journey(null));

    alice.setGameMode(GameMode.SURVIVAL);
    var departedAt = START.plusSeconds(300);
    clock.set(departedAt);
    tracker.checkAsync().get();
    assertThat(journey(alice)).contains(new StatsStore.Journey(departedAt));
    assertThat(tracker.awaitingDeparture(alice.getUniqueId())).isFalse();

    // Coming back and leaving again, or rejoining, never moves the first departure.
    clock.set(departedAt.plusSeconds(600));
    moveTo(alice, "world", 0);
    tracker.checkAsync().get();
    moveTo(alice, "frontier", 0);
    tracker.checkAsync().get();
    tracker.track(alice).get();
    assertThat(tracker.awaitingDeparture(alice.getUniqueId())).isFalse();
    store.recordLeftSpawn(alice.getUniqueId(), clock.get()).get();
    assertThat(journey(alice)).contains(new StatsStore.Journey(departedAt));
  }

  @Test
  void anotherSurvivalWorldCountsEvenAtSpawnTownCoordinates() throws Exception {
    var bob = server.addPlayer("Bob");
    moveTo(bob, "frontier", 0);
    tracker.track(bob).get();

    tracker.checkAsync().get();

    assertThat(journey(bob)).contains(new StatsStore.Journey(START));
  }

  @Test
  void quittingStopsInspectionAndUntrackedPlayersHaveNoJourney() throws Exception {
    var carol = server.addPlayer("Carol");
    moveTo(carol, "world", 0);
    tracker.track(carol).get();
    carol.disconnect();
    tracker.checkAsync().get();

    assertThat(tracker.awaitingDeparture(carol.getUniqueId())).isFalse();
    assertThat(journey(carol)).contains(new StatsStore.Journey(null));
    assertThat(store.readJourney(UUID.randomUUID()).get()).isEmpty();
  }

  private void moveTo(Player player, String worldName, int x) {
    World world = Objects.requireNonNull(server.getWorld(worldName), worldName);
    player.teleport(new Location(world, x, 64, 0));
  }

  private Optional<StatsStore.Journey> journey(Player player) throws Exception {
    return store.readJourney(player.getUniqueId()).get();
  }
}
