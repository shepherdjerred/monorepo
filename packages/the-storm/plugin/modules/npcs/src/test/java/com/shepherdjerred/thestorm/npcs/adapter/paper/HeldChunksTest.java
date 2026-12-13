package com.shepherdjerred.thestorm.npcs.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

import com.shepherdjerred.thestorm.core.world.ChunkTickets;
import com.shepherdjerred.thestorm.npcs.domain.geo.ChunkKey;
import java.util.Set;
import org.bukkit.NamespacedKey;
import org.bukkit.Server;
import org.bukkit.World;
import org.bukkit.plugin.Plugin;
import org.junit.jupiter.api.Test;

final class HeldChunksTest {
  @Test
  void occupancyFollowsBodiesWithoutDroppingOtherHolds() {
    var server = mock(Server.class);
    var world = mock(World.class);
    var plugin = mock(Plugin.class);
    var key = NamespacedKey.minecraft("overworld");
    when(server.getWorld(key)).thenReturn(world);
    when(world.getName()).thenReturn("world");
    var tickets = new ChunkTickets(plugin);
    var held = HeldChunks.paper(server, tickets);
    var home = new ChunkKey(key.asString(), 0, 0);
    var road = new ChunkKey(key.asString(), 8, 0);
    var bridge = new ChunkKey(key.asString(), 9, 0);

    held.hold(Set.of(home));
    held.holdOccupied(Set.of(home));
    assertThat(tickets.holds(world, 0, 0)).isOne();

    held.holdOccupied(Set.of(road));
    assertThat(tickets.holds(world, 0, 0)).isOne();
    assertThat(tickets.holds(world, 8, 0)).isOne();

    held.holdOccupied(Set.of(bridge));
    var sequence = inOrder(world);
    sequence.verify(world).addPluginChunkTicket(8, 0, plugin);
    sequence.verify(world).addPluginChunkTicket(9, 0, plugin);
    sequence.verify(world).removePluginChunkTicket(8, 0, plugin);
    assertThat(tickets.holds(world, 8, 0)).isZero();

    tickets.hold(world, 9, 0);
    held.hold(Set.of());
    assertThat(tickets.holds(world, 0, 0)).isZero();
    assertThat(tickets.holds(world, 9, 0)).isEqualTo(2);

    held.releaseAll();
    assertThat(tickets.holds(world, 9, 0)).isOne();
    tickets.release(world, 9, 0);
    assertThat(tickets.holds(world, 9, 0)).isZero();
  }
}
