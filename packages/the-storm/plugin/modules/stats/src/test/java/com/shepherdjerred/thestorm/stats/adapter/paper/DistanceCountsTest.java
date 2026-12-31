package com.shepherdjerred.thestorm.stats.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.counters.GameCounter;
import com.shepherdjerred.thestorm.core.counters.GameCounters;
import com.shepherdjerred.thestorm.core.players.PlayerVisibility;
import java.time.Instant;
import java.util.Map;
import net.kyori.adventure.text.Component;
import org.bukkit.Statistic;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

final class DistanceCountsTest {

  private final GameCounters counters = new GameCounters(() -> Instant.EPOCH);
  private ServerMock server;
  private PlayerMock player;
  private DistanceCounts distance;

  @BeforeEach
  void start() {
    server = MockBukkit.mock();
    server.addSimpleWorld("world");
    server.addSimpleWorld("world_nether");
    player = server.addPlayer("alice");
    // Movement from before the server was counting.
    player.setStatistic(Statistic.WALK_ONE_CM, 5_000);
    distance = new DistanceCounts(counters, server);
    counters.drain();
  }

  @AfterEach
  void stop() {
    MockBukkit.unmock();
  }

  private void move(Statistic statistic, int centimetres) {
    player.setStatistic(statistic, player.getStatistic(statistic) + centimetres);
  }

  private static Map.Entry<GameCounters.Cell, Long> metres(String way, String world, long amount) {
    return Map.entry(
        new GameCounters.Cell(GameCounter.DISTANCE_METRES, way, world, Instant.EPOCH), amount);
  }

  @Test
  void onlyNewMovementCountsInWholeMetresAndTheRestCarriesOver() {
    move(Statistic.WALK_ONE_CM, 250);
    move(Statistic.SPRINT_ONE_CM, 100);
    move(Statistic.AVIATE_ONE_CM, 90);
    distance.sample();
    assertThat(counters.drain().counts()).containsOnly(metres("foot", "world", 3));

    move(Statistic.WALK_ONE_CM, 60);
    move(Statistic.AVIATE_ONE_CM, 20);
    distance.sample();

    assertThat(counters.drain().counts())
        .containsOnly(metres("foot", "world", 1), metres("elytra", "world", 1));
  }

  @Test
  void movementBeforeAWorldChangeStaysWithTheWorldLeft() {
    var from = player.getWorld();
    move(Statistic.BOAT_ONE_CM, 1_000);
    player.teleport(server.getWorld("world_nether").getSpawnLocation());
    distance.onWorldChange(new PlayerChangedWorldEvent(player, from));

    assertThat(counters.drain().counts()).containsOnly(metres("boat", "world", 10));
  }

  @Test
  void quittingCountsTheLastStretch() {
    move(Statistic.HORSE_ONE_CM, 700);
    distance.onQuit(
        new PlayerQuitEvent(player, Component.empty(), PlayerQuitEvent.QuitReason.DISCONNECTED));

    assertThat(counters.drain().counts()).containsOnly(metres("horse", "world", 7));
  }

  @Test
  void whatStaffMoveInVanishIsSkippedNotSavedUp() {
    PlayerVisibility.set(player, true);
    move(Statistic.FLY_ONE_CM, 10_000);
    distance.sample();
    PlayerVisibility.set(player, false);
    distance.sample();

    assertThat(counters.drain().counts()).isEmpty();
  }
}
