package com.shepherdjerred.thestorm.towns.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.towns.app.ArenaRegions;
import io.papermc.paper.event.entity.EntityKnockbackEvent;
import io.papermc.paper.event.entity.EntityPushedByEntityAttackEvent;
import io.papermc.paper.event.player.PrePlayerAttackEntityEvent;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import org.bukkit.Location;
import org.bukkit.entity.Arrow;
import org.bukkit.event.player.PlayerTeleportEvent;
import org.bukkit.event.player.PlayerTeleportEvent.TeleportCause;
import org.bukkit.util.Vector;
import org.junit.jupiter.api.Test;

final class ArenaCombatTest extends AegisServer {
  @Override
  TownsTestPlugin load() {
    // Cover two interior chunks of the synthetic arena, leaving its corners unwrapped.
    var fixture = directory.resolve("arena-overlays.yml");
    try {
      var sites = Files.readString(Path.of("src/test/resources/heritage-custody.yml"));
      Files.writeString(fixture, sites.replace("62500", "33").replace("62600", "34"));
    } catch (IOException error) {
      throw new UncheckedIOException(error);
    }
    TownsTestPlugin.heritage = fixture;
    return super.load();
  }

  @Test
  void onlyDuelOpponentsCanFightUnderTheServerSpawnOverlay() throws InterruptedException {
    var arenas = plugin.services.require(ArenaRegions.class);
    var inside = new Location(world, 530, Y, 530);
    bindOpponents(arenas, inside);
    var outsider = server.addPlayer("Cara");
    assertThat(outsider.teleport(inside.clone().add(2, 0, 0))).isTrue();
    assertThat(hitAllowed(outsider, bob)).isFalse();
    assertThat(hitAllowed(alice, outsider)).isFalse();
    assertThat(call(push(alice)).isCancelled()).isFalse();
    assertThat(call(push(outsider)).isCancelled()).isTrue();
    assertThat(
            call(new EntityKnockbackEvent(bob, EntityKnockbackEvent.Cause.DAMAGE, new Vector()))
                .isCancelled())
        .isTrue();
    checkArrowAndUnbind(arenas, inside);
  }

  private void bindOpponents(ArenaRegions arenas, Location inside) {
    assertThat(alice.teleport(inside)).isTrue();
    assertThat(bob.teleport(inside.clone().add(1, 0, 0))).isTrue();
    assertThat(hitAllowed(alice, bob)).isFalse();
    arenas.bind(
        "arena", (from, to) -> from.equals(alice.getUniqueId()) && to.equals(bob.getUniqueId()));
    assertThat(call(new PrePlayerAttackEntityEvent(alice, bob, true)).isCancelled()).isFalse();
    assertThat(hitAllowed(alice, bob)).isTrue();
    assertThat(hitAllowed(bob, alice)).isFalse();
  }

  private void checkArrowAndUnbind(ArenaRegions arenas, Location inside)
      throws InterruptedException {
    var arrow = world.spawn(inside, Arrow.class);
    arrow.setShooter(alice);
    assertThat(hitAllowed(arrow, bob)).isTrue();
    assertThat(breakAllowed(alice, inside.getBlock())).isFalse();
    arenas.unbind("arena");
    assertThat(hitAllowed(alice, bob)).isFalse();
    optInToPvp(alice);
    optInToPvp(bob);
    assertThat(hitAllowed(alice, bob)).isFalse();
  }

  private EntityPushedByEntityAttackEvent push(org.bukkit.entity.Player player) {
    return new EntityPushedByEntityAttackEvent(
        bob, EntityKnockbackEvent.Cause.ENTITY_ATTACK, player, new Vector(1, 0, 0));
  }

  @Test
  void arenaPearlsRequireAnActiveFighterAndSameProtectedRegion() {
    var arenas = plugin.services.require(ArenaRegions.class);
    var from = new Location(world, 530, Y, 530);
    var inside = from.clone().add(2, 0, 0);
    var outside = new Location(world, 550, Y, 550);
    assertThat(alice.teleport(from)).isTrue();
    assertThat(bob.teleport(from)).isTrue();
    arenas.bind("arena", (_, _) -> false, alice.getUniqueId()::equals);
    assertThat(
            call(new PlayerTeleportEvent(alice, from, inside, TeleportCause.ENDER_PEARL))
                .isCancelled())
        .isFalse();
    assertThat(
            call(new PlayerTeleportEvent(bob, from, inside, TeleportCause.ENDER_PEARL))
                .isCancelled())
        .isTrue();
    assertThat(
            call(new PlayerTeleportEvent(alice, from, outside, TeleportCause.ENDER_PEARL))
                .isCancelled())
        .isTrue();
  }

  @Test
  void aDifferentHeritageSiteAlwaysKeepsItsProtection() {
    var arenas = plugin.services.require(ArenaRegions.class);
    arenas.bind("arena", (_, _) -> true);
    var protectedSite = new Location(world, 550, Y, 550);
    assertThat(alice.teleport(protectedSite)).isTrue();
    assertThat(bob.teleport(protectedSite.clone().add(1, 0, 0))).isTrue();
    assertThat(hitAllowed(alice, bob)).isFalse();
    assertThat(call(push(alice)).isCancelled()).isTrue();
  }

  @Test
  void matchConsentPermitsOnlyOpponentsAndLeavesSurvivalSwitchesUnlocked()
      throws InterruptedException {
    var arenas = plugin.services.require(ArenaRegions.class);
    var ring = arenas.require("arena");
    var inside = new Location(world, ring.min().x(), Y, ring.min().z());
    bindOpponents(arenas, inside);
    checkArrowAndUnbind(arenas, inside);
  }

  @Test
  void evenOptedInOpponentsCannotFightThroughTheBoundary() throws InterruptedException {
    optInToPvp(alice);
    optInToPvp(bob);
    var arenas = plugin.services.require(ArenaRegions.class);
    var ring = arenas.require("arena");
    arenas.bind("arena", (_, _) -> true);
    var inside = new Location(world, ring.max().x(), Y, ring.max().z());
    var outside = inside.clone().add(1, 0, 0);
    assertThat(alice.teleport(inside)).isTrue();
    assertThat(bob.teleport(outside)).isTrue();
    assertThat(hitAllowed(alice, bob)).isFalse();
    assertThat(hitAllowed(bob, alice)).isFalse();
    assertThat(alice.teleport(outside.clone().add(1, 0, 0))).isTrue();
    assertThat(hitAllowed(alice, bob)).isTrue();
  }
}
