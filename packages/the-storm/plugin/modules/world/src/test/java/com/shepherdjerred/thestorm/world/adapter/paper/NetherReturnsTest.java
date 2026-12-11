package com.shepherdjerred.thestorm.world.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.world.app.ListedWorlds;
import com.shepherdjerred.thestorm.world.app.WildWorld;
import io.papermc.paper.event.entity.EntityPortalReadyEvent;
import java.util.List;
import org.bukkit.NamespacedKey;
import org.bukkit.PortalType;
import org.bukkit.World;
import org.bukkit.WorldCreator;
import org.bukkit.entity.Player;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.MockBukkit;
import org.mockbukkit.mockbukkit.ServerMock;
import org.mockbukkit.mockbukkit.world.WorldMock;

final class NetherReturnsTest {
  private ServerMock server;
  private World overworld;
  private World frontier;
  private World nether;
  private World creative;
  private Player player;
  private ListedWorlds worlds;

  @BeforeEach
  void setUp() {
    server = MockBukkit.mock();
    overworld = world("overworld");
    frontier = world("frontier");
    nether = world("the_nether");
    creative = world("creative");
    player = server.addPlayer();
    worlds = new ListedWorlds(List.of(spec(overworld), spec(frontier)));
  }

  @AfterEach
  void tearDown() {
    MockBukkit.unmock();
  }

  private World world(String name) {
    var world = new WorldMock(WorldCreator.ofKey(NamespacedKey.minecraft(name)));
    server.addWorld(world);
    return world;
  }

  private static WildWorld spec(World world) {
    return new WildWorld(world.getName(), true, 0, 0);
  }

  private void changeWorld(Player traveller, World destination) {
    var from = traveller.getWorld();
    traveller.teleport(destination.getSpawnLocation());
    new NetherReturns(worlds).onWorldChange(new PlayerChangedWorldEvent(traveller, from));
  }

  private World exitWorld(Player traveller) {
    var exit = new EntityPortalReadyEvent(traveller, overworld, PortalType.NETHER);
    // A fresh listener reads the player's persistent state on every attempt.
    new NetherReturns(worlds).onPortalReady(exit);
    assertThat(exit.isCancelled()).isFalse();
    return java.util.Objects.requireNonNull(exit.getTargetWorld());
  }

  @Test
  void twoPlayersUseTheSamePortalAndReturnToTheirRespectiveWorlds() {
    var other = server.addPlayer();
    changeWorld(player, frontier);
    changeWorld(player, nether);
    changeWorld(other, overworld);
    changeWorld(other, nether);
    assertThat(exitWorld(player)).isEqualTo(frontier);
    assertThat(exitWorld(other)).isEqualTo(overworld);
    // A failed exit produces no world change. The next attempt keeps the route.
    assertThat(exitWorld(player)).isEqualTo(frontier);
  }

  @Test
  void oldPlayersAndLaterVisitsFromOutsideSurvivalUsePapersDestination() {
    player.teleport(nether.getSpawnLocation());
    assertThat(exitWorld(player)).isEqualTo(overworld);
    changeWorld(player, frontier);
    changeWorld(player, nether);
    changeWorld(player, creative);
    changeWorld(player, nether);
    assertThat(exitWorld(player)).isEqualTo(overworld);
  }

  @Test
  void respectsDisabledDestinationsOtherPortalTypesAndCustomRoutes() {
    changeWorld(player, frontier);
    changeWorld(player, nether);
    var listener = new NetherReturns(worlds);
    var disabled = new EntityPortalReadyEvent(player, null, PortalType.NETHER);
    listener.onPortalReady(disabled);
    assertThat(disabled.getTargetWorld()).isNull();
    var otherType = new EntityPortalReadyEvent(player, overworld, PortalType.ENDER);
    listener.onPortalReady(otherType);
    assertThat(otherType.getTargetWorld()).isEqualTo(overworld);
    var custom = new EntityPortalReadyEvent(player, creative, PortalType.NETHER);
    listener.onPortalReady(custom);
    assertThat(custom.getTargetWorld()).isEqualTo(creative);
  }

  @Test
  void failsClosedIfTheReturnWorldIsNoLongerASurvivalWorld() {
    changeWorld(player, frontier);
    changeWorld(player, nether);
    var exit = new EntityPortalReadyEvent(player, overworld, PortalType.NETHER);
    new NetherReturns(new ListedWorlds(List.of(spec(overworld)))).onPortalReady(exit);
    assertThat(exit.isCancelled()).isTrue();
  }
}
