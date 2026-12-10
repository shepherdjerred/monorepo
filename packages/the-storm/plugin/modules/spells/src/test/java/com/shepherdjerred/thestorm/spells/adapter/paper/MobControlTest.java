package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.spells.domain.control.ControlKind;
import java.time.Duration;
import java.util.List;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Zombie;
import org.bukkit.event.entity.EntityTargetEvent;
import org.bukkit.event.entity.EntityTargetLivingEntityEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.world.EntitiesLoadEvent;
import org.bukkit.event.world.EntitiesUnloadEvent;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.LivingEntityMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** Mob control always gives the mob back: on expiry, when hurt, unloaded, left or shut down. */
final class MobControlTest {

  private static final Duration CALM = Duration.ofSeconds(5);

  private final Harness harness = new Harness();
  private final MobControl control = newControl();
  private final PlayerMock caster = player("Caster", -10);

  @AfterEach
  void tearDown() {
    harness.close();
  }

  private MobControl newControl() {
    var created =
        new MobControl(
            new Targets(SpellsPaper.immune(harness.config)),
            new Guard(harness.protection),
            harness.server,
            harness.clock);
    harness.server.getPluginManager().registerEvents(created, harness.plugin);
    return created;
  }

  private PlayerMock player(String name, double x) {
    var player = harness.server.addPlayer(name);
    player.teleport(new Location(harness.world, x, 64, 0));
    return player;
  }

  private Zombie zombie(double x) {
    return harness.world.spawn(new Location(harness.world, x, 64, 0), Zombie.class);
  }

  @Test
  void aCalmedMobStandsStillUntilItsTimeRunsOut() {
    var zombie = zombie(-6);
    zombie.setTarget(caster);

    assertThat(control.calm(caster, zombie, CALM)).isTrue();
    assertThat(zombie.isAware()).isFalse();
    assertThat(zombie.getTarget()).isNull();
    assertThat(control.controlOf(zombie)).contains(ControlKind.CALM);

    harness.clock.advance(CALM.minusSeconds(1));
    control.tick();
    assertThat(zombie.isAware()).isFalse();

    harness.clock.advance(Duration.ofSeconds(1));
    control.tick();
    assertThat(zombie.isAware()).isTrue();
    assertThat(control.controlOf(zombie)).isEmpty();
  }

  @Test
  void aCalmedMobWakesWhenHurt() {
    var zombie = zombie(-6);
    control.calm(caster, zombie, CALM);

    Entity attacker = caster;
    ((LivingEntityMock) zombie).simulateDamage(1, attacker);

    assertThat(zombie.isAware()).isTrue();
    assertThat(control.controlOf(zombie)).isEmpty();
  }

  @Test
  void mobsAreRestoredWhenTheirCasterLeaves() {
    var calmed = zombie(-6);
    var other = player("Other", -12);
    var notMine = zombie(-7);
    control.calm(caster, calmed, CALM);
    control.calm(other, notMine, CALM);

    harness
        .server
        .getPluginManager()
        .callEvent(
            new PlayerQuitEvent(
                caster, Component.empty(), PlayerQuitEvent.QuitReason.DISCONNECTED));

    assertThat(calmed.isAware()).isTrue();
    assertThat(notMine.isAware()).isFalse();
  }

  @Test
  void stoppingThePluginRestoresEveryControlledMob() {
    var calmed = zombie(-6);
    var charmed = zombie(-7);
    control.calm(caster, calmed, CALM);
    control.charm(caster, charmed, CALM);

    control.releaseAll();

    assertThat(calmed.isAware()).isTrue();
    assertThat(control.controlOf(calmed)).isEmpty();
    assertThat(control.controlOf(charmed)).isEmpty();
  }

  @Test
  void anUnloadingMobIsSavedAwake() {
    var zombie = zombie(-6);
    control.calm(caster, zombie, CALM);

    harness
        .server
        .getPluginManager()
        .callEvent(
            new EntitiesUnloadEvent(zombie.getLocation().getChunk(), List.<Entity>of(zombie)));

    assertThat(zombie.isAware()).isTrue();
    assertThat(control.controlOf(zombie)).isEmpty();
  }

  @Test
  void aMobACrashSavedWhileCalmedWakesWhenItLoads() {
    var zombie = zombie(-6);
    control.calm(caster, zombie, CALM);
    // The server died with the mob calmed; the next run has no record of it.
    var restarted = newControl();

    harness
        .server
        .getPluginManager()
        .callEvent(new EntitiesLoadEvent(zombie.getLocation().getChunk(), List.<Entity>of(zombie)));

    assertThat(zombie.isAware()).isTrue();
    assertThat(restarted.controlOf(zombie)).isEmpty();
  }

  @Test
  void aCharmedMobNeverTargetsItsCasterButMayFightOthers() {
    var charmed = zombie(-6);
    var foe = zombie(-4);
    control.charm(caster, charmed, CALM);

    var atCaster =
        new EntityTargetLivingEntityEvent(
            charmed, caster, EntityTargetEvent.TargetReason.CLOSEST_PLAYER);
    var atFoe =
        new EntityTargetLivingEntityEvent(charmed, foe, EntityTargetEvent.TargetReason.CUSTOM);
    harness.server.getPluginManager().callEvent(atCaster);
    harness.server.getPluginManager().callEvent(atFoe);

    assertThat(atCaster.isCancelled()).isTrue();
    assertThat(atFoe.isCancelled()).isFalse();
  }

  @Test
  void scriptedMobsAndMobsSwitchedOffElsewhereAreNeverControlled() {
    var scripted = zombie(-6);
    scripted.addScoreboardTag("storm_scripted_npc");
    var frozenByAnotherPlugin = zombie(-7);
    frozenByAnotherPlugin.setAware(false);

    assertThat(control.calm(caster, scripted, CALM)).isFalse();
    assertThat(scripted.isAware()).isTrue();
    assertThat(control.calm(caster, frozenByAnotherPlugin, CALM)).isFalse();

    control.releaseAll();
    assertThat(frozenByAnotherPlugin.isAware()).isFalse();
  }
}
