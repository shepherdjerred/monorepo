package com.shepherdjerred.thestorm.world.adapter.paper;

import static java.util.Objects.requireNonNull;
import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.module.Services;
import com.shepherdjerred.thestorm.core.world.ArenaSessions;
import com.shepherdjerred.thestorm.world.app.ListedWorlds;
import com.shepherdjerred.thestorm.world.app.WildWorld;
import io.papermc.paper.event.entity.EntityPortalReadyEvent;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.bukkit.NamespacedKey;
import org.bukkit.PortalType;
import org.bukkit.World;
import org.bukkit.WorldCreator;
import org.bukkit.entity.EnderPearl;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Player;
import org.bukkit.event.player.PlayerChangedWorldEvent;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.event.player.PlayerTeleportEvent.TeleportCause;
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
  private final Set<UUID> fighters = new HashSet<>();
  private WorldTime time;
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
    worlds = new ListedWorlds(List.of(spec(frontier), spec(overworld)));
    var services = new Services();
    services.provide(ArenaSessions.class, fighters::contains);
    time = new WorldTime(server, worlds, services);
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

  /** A vanilla portal trip, from Paper's own event to the completed world change. */
  private void changeWorld(Player traveller, World destination) {
    changeWorld(traveller, destination, TeleportCause.NETHER_PORTAL);
  }

  private void changeWorld(Player traveller, World destination, TeleportCause cause) {
    var from = traveller.getWorld();
    var start = from.getSpawnLocation();
    var to = destination.getSpawnLocation();
    var returns = returns();
    returns.onTeleport(new PlayerTeleportEvent(traveller, start, to, cause));
    traveller.teleport(to);
    returns.onWorldChange(new PlayerChangedWorldEvent(traveller, from));
  }

  /** A fresh listener reads the player's persistent state on every attempt. */
  private NetherReturns returns() {
    return new NetherReturns(worlds, time);
  }

  private World exitWorld(Entity through) {
    var exit = new EntityPortalReadyEvent(through, overworld, PortalType.NETHER);
    returns().onPortalReady(exit);
    assertThat(exit.isCancelled()).isFalse();
    return requireNonNull(exit.getTargetWorld());
  }

  private void play(Player traveller, World world, int minutes) {
    traveller.teleport(world.getSpawnLocation());
    for (var minute = 0; minute < minutes; minute++) time.sample();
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
  void aTripThroughTheArenaKeepsThePlayersMainWorld() {
    play(player, frontier, 30);
    changeWorld(player, nether);
    // The arena stands in the original overworld and returns fighters by plugin.
    changeWorld(player, overworld, TeleportCause.PLUGIN);
    fighters.add(player.getUniqueId());
    for (var minute = 0; minute < 60; minute++) time.sample();
    fighters.clear();
    changeWorld(player, nether, TeleportCause.PLUGIN);
    assertThat(exitWorld(player)).isEqualTo(frontier);
  }

  @Test
  void aCommandIntoTheNetherLeadsOutToTheWorldWithTheMostRecentTime() {
    play(player, frontier, 5);
    play(player, overworld, 30);
    changeWorld(player, frontier);
    changeWorld(player, nether, TeleportCause.COMMAND);
    assertThat(exitWorld(player)).isEqualTo(overworld);
  }

  @Test
  void aVanillaPortalBeatsTimeSpentElsewhere() {
    play(player, frontier, 30);
    changeWorld(player, overworld, TeleportCause.PLUGIN);
    changeWorld(player, nether);
    assertThat(exitWorld(player)).isEqualTo(overworld);
  }

  @Test
  void playersWithNoHistoryLeaveForTheDefaultWorld() {
    player.teleport(nether.getSpawnLocation());
    assertThat(exitWorld(player)).isEqualTo(frontier);
  }

  @Test
  void aPearlThroughThePortalFollowsItsThrowersRoute() {
    play(player, frontier, 1);
    changeWorld(player, nether);
    var pearl = nether.spawn(nether.getSpawnLocation(), EnderPearl.class);
    pearl.setShooter(player);
    assertThat(exitWorld(pearl)).isEqualTo(frontier);
    var stray = nether.spawn(nether.getSpawnLocation(), EnderPearl.class);
    assertThat(exitWorld(stray)).isEqualTo(overworld);
  }

  @Test
  void respectsDisabledDestinationsOtherPortalTypesAndCustomRoutes() {
    changeWorld(player, frontier);
    changeWorld(player, nether);
    var listener = returns();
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
    new NetherReturns(new ListedWorlds(List.of(spec(overworld))), time).onPortalReady(exit);
    assertThat(exit.isCancelled()).isTrue();
  }
}
