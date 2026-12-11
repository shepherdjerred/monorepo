package com.shepherdjerred.thestorm.rwf;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.rwf.adapter.content.Schematic;
import com.shepherdjerred.thestorm.rwf.adapter.content.SchematicWriter;
import com.shepherdjerred.thestorm.rwf.app.RwfFeatures;
import com.shepherdjerred.thestorm.rwf.app.map.MapResources;
import com.shepherdjerred.thestorm.rwf.domain.match.MatchEvent;
import com.shepherdjerred.thestorm.rwf.domain.match.MatchSnapshot;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.CompletableFuture;
import org.bukkit.GameMode;
import org.bukkit.Location;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.event.inventory.ClickType;
import org.bukkit.event.inventory.InventoryAction;
import org.bukkit.event.inventory.InventoryClickEvent;
import org.bukkit.event.inventory.InventoryType;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

class RwfCandidateVisitsTest {
  @TempDir Path directory;
  private @Nullable RwfHarness running;

  private RwfHarness start() {
    var harness = RwfHarness.prepare(directory);
    running = harness;
    harness.features = RwfFeatures.ALL;
    candidateMaps();
    return harness.enable(directory);
  }

  private void candidateMaps() {
    try {
      // These cases exercise visits and evacuation, not the shipped 65,536-block map. Small,
      // distinct maps still run real terrain preparation without making readiness depend on how
      // quickly MockBukkit can paste two full production schematics under shared-host load.
      var blocks = new int[16 * 4 * 16];
      blocks[(1 * 16 + 7) * 16 + 2] = 1;
      blocks[(1 * 16 + 7) * 16 + 13] = 1;
      var schematic =
          new Schematic(
              new Schematic.Dimensions(16, 4, 16),
              List.of("minecraft:air", "minecraft:tnt[unstable=false]"),
              blocks);
      writeCandidate("training-yard", "Training Yard", 0, schematic);
      writeCandidate("other-yard", "Other Yard", 1024, schematic);
    } catch (IOException error) {
      throw new UncheckedIOException(error);
    }
  }

  private void writeCandidate(String id, String name, int x, Schematic blocks) throws IOException {
    var path = directory.resolve("rwf/maps").resolve(id);
    Files.createDirectories(path);
    Files.write(path.resolve("blocks.schem"), SchematicWriter.write(blocks));
    Files.writeString(
        path.resolve("details.json"),
        "{\"version\":1,\"blocksSha256\":\"%s\",\"containers\":[],\"signs\":[]}"
            .formatted(blocks.sha256()));
    Files.writeString(
        path.resolve("map.yml"),
        """
        id: %s
        name: %s
        author: The Storm
        description: Candidate visit fixture
        region:
          min: { x: %d, y: 64, z: 0 }
          max: { x: %d, y: 67, z: 15 }
        spectator: { x: %s, y: 66.0, z: 7.5, yaw: 0.0, pitch: 45.0 }
        teams:
          - color: RED
            spawns:
              - { x: %s, y: 65.0, z: 6.5, yaw: 0.0, pitch: 0.0 }
          - color: BLUE
            spawns:
              - { x: %s, y: 65.0, z: 6.5, yaw: 0.0, pitch: 0.0 }
        bombs:
          - { id: red-1, team: RED, at: { x: %d, y: 65, z: 7 } }
          - { id: blue-1, team: BLUE, at: { x: %d, y: 65, z: 7 } }
        nukes: []
        blocksSha256: %s
        """
            .formatted(
                id, name, x, x + 15, x + 7.5, x + 1.5, x + 14.5, x + 2, x + 13, blocks.sha256()));
  }

  @AfterEach
  void stop() {
    if (running != null) running.close();
  }

  private static void ready(RwfHarness harness) {
    harness.until(() ->
        harness.snapshot().ballot().orElseThrow().visits().orElseThrow().readyAt().isPresent());
  }

  private static void click(RwfHarness harness, PlayerMock player, int slot) {
    var event =
        new InventoryClickEvent(
            player.getOpenInventory(),
            InventoryType.SlotType.CONTAINER,
            slot,
            ClickType.LEFT,
            InventoryAction.PICKUP_ALL);
    harness.server.getPluginManager().callEvent(event);
    assertThat(event.isCancelled()).isTrue();
    harness.ticks(2);
  }

  @Test
  void
      visitingKeepsInventoriesAndFlightIndependentOfOtherPlayersAndReturnsBeforeWinnerActivation() {
    var harness = start();
    ready(harness);
    var alice = harness.loadedPlayer("Alice");
    var bob = harness.loadedPlayer("Bob");
    harness.enter(alice);
    harness.enter(bob);
    var activations = new ArrayList<String>();
    var registration =
        harness
            .services
            .require(MapResources.class)
            .register(
                new MapResources.Handler() {
                  @Override
                  public CompletableFuture<Void> prepare(String mapId) {
                    assertThat(alice.getWorld()).isEqualTo(harness.lobbyWorld);
                    assertThat(bob.getWorld()).isEqualTo(harness.lobbyWorld);
                    activations.add(mapId);
                    return CompletableFuture.completedFuture(null);
                  }

                  @Override
                  public void release(String mapId) {}
                });
    try {
      assertThat(harness.snapshot().mapId()).isEmpty();
      alice.performCommand("rwf maps");
      assertThat(alice.getOpenInventory().getTopInventory().getSize()).isEqualTo(45);
      alice.closeInventory();
      alice.performCommand("rwf visit training-yard");
      assertThat(alice.getWorld()).isEqualTo(harness.rwf);
      assertThat(alice.getGameMode()).isEqualTo(GameMode.ADVENTURE);
      assertThat(alice.getAllowFlight()).isTrue();
      assertThat(alice.isFlying()).isTrue();
      assertThat(
              alice.simulateDamage(4, DamageSource.builder(DamageType.FALL).build()).isCancelled())
          .isTrue();
      assertThat(bob.getWorld()).isEqualTo(harness.lobbyWorld);
      assertThat(harness.snapshot().phase()).isEqualTo(MatchSnapshot.PhaseKind.LOBBY);
      alice.performCommand("rwf maps");
      var trainingIndex =
          harness.snapshot().ballot().orElseThrow().candidates().stream()
              .map(candidate -> candidate.mapId())
              .toList()
              .indexOf("training-yard");
      click(harness, alice, 28 + trainingIndex * 3);
      assertThat(harness.snapshot().ballot().orElseThrow().votes()).hasSize(1);
      alice.closeInventory();
      alice.teleport(new Location(harness.rwf, 1000, -40, 1000));
      harness.ticks(2);
      assertThat(alice.getLocation().getY()).isGreaterThan(0);
      assertThat(alice.getWorld()).isEqualTo(harness.rwf);
      bob.performCommand("rwf visit other-yard");
      assertThat(bob.isFlying()).isTrue();
      assertThat(bob.getLocation().getX()).isGreaterThan(1024);
      assertThat(alice.getLocation().getX()).isLessThan(64);
      harness.tick(Duration.ofSeconds(89));
      assertThat(harness.snapshot().ballot().orElseThrow().closed()).isFalse();
      harness.tick(Duration.ofSeconds(1));
      harness.until(() -> !activations.isEmpty());
      assertThat(activations).containsExactly("training-yard");
      assertThat(alice.isFlying()).isFalse();
      assertThat(bob.isFlying()).isFalse();
    } finally {
      registration.close();
    }
  }

  @Test
  void aWinnerResourceFailureEvacuatesVisitorsAndPublishesStopAndResetWithAdmissionClosed() {
    var harness = start();
    ready(harness);
    var alice = harness.loadedPlayer("Alice");
    harness.enter(alice);
    alice.performCommand("rwf visit training-yard");
    assertThat(alice.isFlying()).isTrue();
    var events = new ArrayList<MatchEvent>();
    var watcher = harness.events().subscribe(notification -> events.add(notification.event()));
    var resources =
        harness
            .services
            .require(MapResources.class)
            .register(
                new MapResources.Handler() {
                  @Override
                  public CompletableFuture<Void> prepare(String mapId) {
                    return CompletableFuture.failedFuture(
                        new IllegalStateException("Rejected winner resources"));
                  }

                  @Override
                  public void release(String mapId) {}
                });
    try {
      // The first lobby tick starts the waiting timer; joining alone does not advance the match.
      harness.ticks(1);
      harness.tick(Duration.ofSeconds(91));
      harness.until(() -> events.stream().anyMatch(MatchEvent.ResetDone.class::isInstance));
      assertThat(events).anyMatch(MatchEvent.Stop.class::isInstance);
      assertThat(harness.view().current()).isEmpty();
      assertThat(alice.getWorld()).isEqualTo(harness.overworld);
      assertThat(alice.isFlying()).isFalse();
      assertThat(alice.getAllowFlight()).isFalse();
    } finally {
      resources.close();
      watcher.close();
    }
  }

  @Test
  void abortingAnOpenBallotEvacuatesASpectatorOnCandidateTerrainBeforeReleasingIt() {
    var harness = start();
    ready(harness);
    var visitor = harness.loadedPlayer("Visitor");
    var watcher = harness.loadedPlayer("Watcher");
    harness.enter(visitor);
    visitor.performCommand("rwf visit training-yard");
    watcher.performCommand("rwf spectate");
    harness.until(() -> watcher.getGameMode() == GameMode.SPECTATOR);
    // Explicit terrain-ownership fixture: lobby members are not followable living fighters yet.
    // A spectator already on held terrain must be evacuated on cancel, as on prepare/select.
    watcher.setLocation(visitor.getLocation());
    watcher.setSpectatorTarget(visitor);
    assertThat(watcher.getWorld()).isEqualTo(harness.rwf);
    assertThat(watcher.getSpectatorTarget()).isEqualTo(visitor);

    harness.server.dispatchCommand(harness.server.getConsoleSender(), "rwf admin stop");
    // Check synchronously: a later ballot also evacuates watchers, after old terrain is released.
    assertThat(watcher.getWorld()).isEqualTo(harness.lobbyWorld);
    assertThat(watcher.getSpectatorTarget()).isNull();
    assertThat(watcher.getGameMode()).isEqualTo(GameMode.SPECTATOR);
  }

  @Test
  void leavingOrReturningDuringAVisitClearsGrantedFlight() {
    var harness = start();
    ready(harness);
    var alice = harness.loadedPlayer("Alice");
    harness.enter(alice);
    alice.performCommand("rwf visit training-yard");
    assertThat(alice.isFlying()).isTrue();
    alice.performCommand("rwf return");
    assertThat(alice.getWorld()).isEqualTo(harness.lobbyWorld);
    assertThat(alice.getAllowFlight()).isFalse();
    alice.performCommand("rwf visit training-yard");
    alice.performCommand("rwf leave");
    harness.until(() -> alice.getWorld().equals(harness.overworld));
    assertThat(alice.isFlying()).isFalse();
    assertThat(alice.getAllowFlight()).isFalse();
  }
}
