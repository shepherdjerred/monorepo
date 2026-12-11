package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.result.Result;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.attribute.Attribute;
import org.bukkit.event.EventHandler;
import org.bukkit.event.Listener;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;

final class TeleportsTest {

  private final Harness harness = new Harness();

  @AfterEach
  void tearDown() {
    harness.close();
  }

  @Test
  void aCancelledPluginTeleportReportsFailureAndKeepsFallDistance() {
    var player = harness.server.addPlayer();
    var from = player.getLocation();
    var destination = from.clone().add(3, 0, 0);
    player.setFallDistance(7);
    harness.server.getPluginManager().registerEvents(new TeleportVeto(), harness.plugin);

    assertThat(Teleports.teleport(player, destination)).isFalse();
    assertThat(player.getLocation()).isEqualTo(from);
    assertThat(player.getFallDistance()).isEqualTo(7);
  }

  @Test
  void sizedArrivalSkipsCrampedDeniedAndOccupiedSpots() {
    var source = new SightWorld(harness.server, "source");
    var dest = new SightWorld(harness.server, "destination");
    harness.server.addWorld(source);
    harness.server.addWorld(dest);
    var player = new SightWorld.SeeingPlayer(harness.server, "Traveller");
    harness.server.addPlayer(player);
    player.teleport(new Location(source, -10.5, 100, 0.5));
    player.getAttribute(Attribute.SCALE).setBaseValue(2);
    var mark = new Location(dest, 0.5, 100, 0.5);
    for (var x = -6; x <= 2; x++) {
      dest.getBlockAt(x, 99, 0).setType(Material.STONE);
    }
    for (var y = 103; y <= 105; y++) {
      dest.getBlockAt(-1, y, 0).setType(Material.STONE);
    }
    var other = new SightWorld.SeeingPlayer(harness.server, "Occupant");
    harness.server.addPlayer(other);
    other.teleport(new Location(dest, -3, 100, 0.5));
    var teleports = new Teleports(new Guard(harness.protection));

    var arrival = teleports.sizedArrival(player, player, mark, 6);

    assertThat(arrival).isEqualTo(Result.ok(new Location(dest, -4.5, 100, 0.5)));
    assertThat(teleports.sizedArrival(player, player, mark, 2)).isInstanceOf(Result.Err.class);
  }

  static final class TeleportVeto implements Listener {
    @EventHandler
    void veto(PlayerTeleportEvent event) {
      if (event.getCause() == PlayerTeleportEvent.TeleportCause.PLUGIN) {
        event.setCancelled(true);
      }
    }
  }
}
