package com.shepherdjerred.thestorm.world.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.world.domain.CircleEdge;
import java.util.ArrayList;
import java.util.List;
import org.bukkit.Location;
import org.bukkit.World;
import org.bukkit.entity.Player;
import org.bukkit.event.player.PlayerMoveEvent;
import org.bukkit.event.player.PlayerRespawnEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;

final class CircleBordersTest {
  private World world;
  private Player player;
  private final RecordingDisplay display = new RecordingDisplay();

  @BeforeEach
  void setUp() {
    var server = MockBukkit.mock();
    world = server.addSimpleWorld("skylands");
    world.setSpawnLocation(new Location(world, 0, 80, 0));
    player = server.addPlayer();
  }

  @AfterEach
  void tearDown() {
    MockBukkit.unmock();
  }

  private CircleBorders borders() {
    return new CircleBorders(
        List.of(new CircleEdge("skylands", 0, 0, 3000)),
        Runnable::run,
        display,
        new com.shepherdjerred.thestorm.core.hud.ActionBarChannel(
            java.time.InstantSource.system(), _ -> true));
  }

  private PlayerMoveEvent move(double fromX, double fromZ, double toX, double toZ) {
    return new PlayerMoveEvent(
        player, new Location(world, fromX, 80, fromZ), new Location(world, toX, 80, toZ));
  }

  @Test
  void stopsDiagonalMovementBeforeTheSquareNativeBorder() {
    var event = move(2100, 2100, 2200, 2200);
    borders().onMove(event);
    assertThat(event.isCancelled()).isTrue();
  }

  @Test
  void stopsAStepAcrossTheEdgeInsideOneBlock() {
    var event = move(2999.6, 0.5, 3000.4, 0.5);
    borders().onMove(event);
    assertThat(event.isCancelled()).as("crossing inside one block").isTrue();
  }

  @Test
  void neverSendsAPlayerOutsideTheEdgeToSpawn() {
    var at = new Location(world, 3000.3, 80, 0.5);
    player.teleport(at);
    var borders = borders();
    var outward = move(3000.3, 0.5, 3000.9, 0.5);
    borders.onMove(outward);
    assertThat(outward.isCancelled()).as("farther out is stopped").isTrue();
    assertThat(player.getLocation()).as("stopped, not sent to spawn").isEqualTo(at);
    var inward = move(3000.3, 0.5, 2999.8, 0.5);
    borders.onMove(inward);
    assertThat(inward.isCancelled()).as("walking back in").isFalse();
  }

  @Test
  void showsAVanillaWallNearTheEdgeAndClearsItAway() {
    var borders = borders();
    borders.onMove(move(0, 0, 1, 0));
    assertThat(display.events).isEmpty();
    borders.onMove(move(2970, 0, 2971, 0));
    assertThat(display.events).singleElement().asString().startsWith("show");
    var wall = display.walls.getFirst();
    assertThat(wall.contains(2971, 0)).isTrue();
    assertThat(wall.centerX() + wall.size() / 2)
        .isCloseTo(3000, org.assertj.core.api.Assertions.within(0.5));
    borders.onMove(move(2971, 0, 2900, 0));
    assertThat(display.events).containsExactly("show", "clear");
  }

  @Test
  void aRefusedMoveKeepsTheWallWhereThePlayerStands() {
    var borders = borders();
    var event = move(2999.5, 0, 3000.5, 0);
    borders.onMove(event);
    assertThat(event.isCancelled()).isTrue();
    assertThat(display.walls)
        .singleElement()
        .satisfies(wall -> assertThat(wall.contains(2999.5, 0)).isTrue());
  }

  @Test
  void rejectsOutsideTeleportsAndAllowsTheExactRadius() {
    var borders = borders();
    var outside =
        new PlayerTeleportEvent(
            player, new Location(world, 0, 80, 0), new Location(world, 3000, 80, 1));
    borders.onTeleport(outside);
    assertThat(outside.isCancelled()).isTrue();
    var edge =
        new PlayerTeleportEvent(
            player, new Location(world, 0, 80, 0), new Location(world, 3000, 80, 0));
    borders.onTeleport(edge);
    assertThat(edge.isCancelled()).isFalse();
  }

  @Test
  void aTeleportToTheEdgeShowsTheWallThere() {
    var borders = borders();
    var event =
        new PlayerTeleportEvent(
            player, new Location(world, 0, 80, 0), new Location(world, 0, 80, 2990));
    borders.onTeleported(event);
    assertThat(display.walls)
        .singleElement()
        .satisfies(wall -> assertThat(wall.contains(0, 2990)).isTrue());
  }

  @Test
  void replacesOutsideRespawnWithExistingSpawnAboveTheVoid() {
    var borders = borders();
    var spawn = new Location(world, 0, 80, 0);
    world.setSpawnLocation(spawn);
    var event =
        new PlayerRespawnEvent(
            player,
            new Location(world, 2900, 80, 2900),
            false,
            false,
            false,
            PlayerRespawnEvent.RespawnReason.DEATH);
    borders.onRespawn(event);
    assertThat(event.getRespawnLocation()).isEqualTo(spawn);
  }

  private static final class RecordingDisplay implements WallDisplay {
    final List<String> events = new ArrayList<>();
    final List<CircleEdge.Wall> walls = new ArrayList<>();

    @Override
    public void show(Player player, CircleEdge.Wall wall) {
      events.add("show");
      walls.add(wall);
    }

    @Override
    public void clear(Player player) {
      events.add("clear");
    }
  }
}
