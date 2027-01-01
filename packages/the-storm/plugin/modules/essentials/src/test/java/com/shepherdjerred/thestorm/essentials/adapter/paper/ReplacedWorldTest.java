package com.shepherdjerred.thestorm.essentials.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.world.GeneratedWorlds;
import com.shepherdjerred.thestorm.core.world.ReplacedWorldData;
import com.shepherdjerred.thestorm.core.world.WorldEntry;
import com.shepherdjerred.thestorm.essentials.adapter.db.JooqHomeStore;
import com.shepherdjerred.thestorm.essentials.adapter.db.ReplacedWorldPlaces;
import com.shepherdjerred.thestorm.essentials.adapter.files.SavedRespawn;
import com.shepherdjerred.thestorm.essentials.app.RuntimeDestinations;
import com.shepherdjerred.thestorm.essentials.domain.home.Home;
import com.shepherdjerred.thestorm.essentials.domain.home.HomeRules;
import com.shepherdjerred.thestorm.essentials.domain.place.PlaceName;
import com.shepherdjerred.thestorm.essentials.domain.place.Position;
import com.shepherdjerred.thestorm.essentials.testing.FakeWallets;
import com.shepherdjerred.thestorm.essentials.testing.MovingPlayer;
import com.shepherdjerred.thestorm.essentials.testing.PaperHarness;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

/** What essentials forgets, and what it says, when Skylands was replaced or stays closed. */
final class ReplacedWorldTest {
  private static final Position OLD = new Position("skylands", 9.5, 90, 9.5, 0, 0);
  private static final Position FARM = new Position("world", 3.5, 5, 3.5, 0, 0);
  private static final Position FAR = new Position("map2", 3.5, 5, 3.5, 0, 0);
  private static final UUID ALICE = new UUID(0, 10);

  @TempDir private Path directory;
  private final GeneratedWorlds generated = new GeneratedWorlds();
  private PaperHarness harness;

  @AfterEach
  void stop() {
    harness.close();
  }

  @BeforeEach
  void start() {
    harness =
        PaperHarness.start(
            directory,
            new FakeWallets(),
            services -> services.provide(GeneratedWorlds.class, generated));
  }

  private MovingPlayer join() {
    return new MovingPlayer(harness.server, "Alice");
  }

  @Test
  void savedPlacesInTheReplacedWorldAreCleared() {
    var homes = new JooqHomeStore(harness.database);
    homes.set(ALICE, new Home(new PlaceName("sky"), OLD), 5).join();
    homes.set(ALICE, new Home(HomeRules.BED, OLD), 5).join();
    homes.set(ALICE, new Home(new PlaceName("farm"), FARM), 5).join();
    // No such world is loaded here, and its home must stay.
    homes.set(ALICE, new Home(new PlaceName("far"), FAR), 5).join();

    var cleared =
        harness
            .database
            .write(sql ->
                ReplacedWorldPlaces.clear(
                    sql, new ReplacedWorldData.Replaced("skylands", Optional.empty())))
            .join();

    assertThat(cleared).isEqualTo(2);
    assertThat(homes.homes(ALICE).join())
        .extracting(Home::position)
        .containsExactlyInAnyOrder(FARM, FAR);
  }

  @Test
  void aRespawnLeftInTheReplacedWorldIsForgottenWhenThePlayerReturns() {
    generated.loaded(
        "skylands", new GeneratedWorlds.Generation("isles-v1-1", false, new java.util.UUID(0, 2)));
    var skylands = harness.server.addSimpleWorld("skylands");
    var player = join();
    player.setRespawnLocation(new Location(skylands, 9, 90, 9), true);

    harness.server.addPlayer(player);

    harness.until(() -> player.getRespawnLocation(false) == null);
  }

  @Test
  void aBedInTheNewWorldIsKept() {
    generated.loaded(
        "skylands", new GeneratedWorlds.Generation("isles-v1-1", false, new java.util.UUID(0, 2)));
    var skylands = harness.server.addSimpleWorld("skylands");
    var player = join();
    var homes = new JooqHomeStore(harness.database);
    homes.set(player.getUniqueId(), new Home(HomeRules.BED, OLD), 5).join();

    harness.server.addPlayer(player);

    harness.until(() -> player.getRespawnLocation(false) != null);
    assertThat(player.getRespawnLocation(false)).extracting(Location::getWorld).isEqualTo(skylands);
  }

  @Test
  void aHomeInAClosedWorldSaysWhyItIsClosed() {
    generated.missing("skylands");
    harness
        .services
        .require(WorldEntry.class)
        .restrict(
            "skylands",
            _ -> Optional.of(new WorldEntry.Refusal(Component.text("Under repair"), true)));
    var player = join();
    harness.server.addPlayer(player);
    new JooqHomeStore(harness.database)
        .set(player.getUniqueId(), new Home(new PlaceName("sky"), OLD), 5)
        .join();

    player.performCommand("home sky");

    harness.awaitMessage(player, "Under repair");
  }

  @Test
  void aPlayerWhoseWorldIsGoneStartsAtSpawnOnce() {
    var gone = new UUID(5, 5);
    var main = harness.server.getWorld("world").getUID();
    var bob = new UUID(0, 11);
    var stranded =
        new StrandedPlayers(
            harness.server,
            harness.services.require(RuntimeDestinations.class),
            CompletableFuture.completedFuture(
                new SavedRespawn.Scan(List.of(), Map.of(ALICE, gone, bob, main), List.of())));

    assertThat(stranded.elsewhere(ALICE))
        .hasValueSatisfying(spawn ->
            assertThat(spawn.toVector()).isEqualTo(new org.bukkit.util.Vector(0.5, 5, 0.5)));
    assertThat(stranded.elsewhere(ALICE)).isEmpty();
    assertThat(stranded.elsewhere(bob)).isEmpty();
  }
}
