package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.towns.domain.land.ChunkPos;
import java.util.List;
import java.util.Objects;
import java.util.Set;
import org.bukkit.event.world.PortalCreateEvent;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

final class PortalReservationTest extends AegisServer {
  @ParameterizedTest
  @ValueSource(strings = {"world", "frontier", "map2", "skylands"})
  void newExitsFromAnyLaunchWorldCannotInvalidateAScan(String source) {
    var origin = Objects.requireNonNull(server.getWorld(source));
    alice.teleport(new org.bukkit.Location(origin, 320, Y, 320));
    var nether = TownsTestPlugin.addWorld(server, "world_nether");
    var nearby = new ChunkPos(nether.getName(), 21, 21);
    var listener = new PortalClearance(Set.of(nearby)::contains);
    var first = nether.getBlockAt(335, Y, 336).getState();
    var second = nether.getBlockAt(336, Y, 336).getState();
    var portal =
        new PortalCreateEvent(
            List.of(first, second), nether, alice, PortalCreateEvent.CreateReason.NETHER_PAIR);
    listener.onCreate(portal);
    assertThat(portal.isCancelled()).isTrue();
    var far =
        new PortalCreateEvent(
            List.of(first), nether, alice, PortalCreateEvent.CreateReason.NETHER_PAIR);
    listener.onCreate(far);
    assertThat(far.isCancelled()).isFalse();
  }
}
