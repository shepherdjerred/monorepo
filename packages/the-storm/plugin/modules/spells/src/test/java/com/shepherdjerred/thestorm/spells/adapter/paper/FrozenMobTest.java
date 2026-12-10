package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.spells.domain.control.ControlKind;
import java.time.Duration;
import java.util.List;
import net.kyori.adventure.text.Component;
import org.bukkit.Location;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.Entity;
import org.bukkit.entity.Zombie;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.player.PlayerQuitEvent;
import org.bukkit.event.world.EntitiesLoadEvent;
import org.bukkit.event.world.EntitiesUnloadEvent;
import org.bukkit.util.Vector;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.LivingEntityMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * A frozen mob has no AI, no gravity and no part in any fight, and it always comes back exactly as
 * it was: on expiry, unload, its caster leaving, plugin stop and after a crash.
 */
final class FrozenMobTest {

  private static final Duration FROZEN = Duration.ofSeconds(4);

  private final Harness harness = new Harness();
  private final MobControl control = newControl();
  private final PlayerMock caster = harness.server.addPlayer("Caster");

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

  @AfterEach
  void tearDown() {
    harness.close();
  }

  private Zombie zombie(double x) {
    return harness.world.spawn(new Location(harness.world, x, 64, 0), Zombie.class);
  }

  private static void assertThawed(Zombie zombie) {
    assertThat(zombie.isAware()).isTrue();
    assertThat(zombie.hasGravity()).isTrue();
    assertThat(zombie.getPersistentDataContainer().getKeys()).isEmpty();
  }

  @Test
  void aFrozenMobHangsStillUntilItsTimeRunsOut() {
    var zombie = zombie(-6);
    zombie.setTarget(caster);
    zombie.setVelocity(new Vector(0.4, 0.2, 0));

    assertThat(control.freeze(caster, zombie, FROZEN)).isTrue();
    assertThat(control.controlOf(zombie)).contains(ControlKind.FROZEN);
    assertThat(zombie.isAware()).isFalse();
    assertThat(zombie.hasGravity()).isFalse();
    assertThat(zombie.getTarget()).isNull();
    assertThat(zombie.getVelocity()).isEqualTo(new Vector());

    zombie.setVelocity(new Vector(0, -1, 0));
    control.tick();
    assertThat(zombie.getVelocity()).as("held still").isEqualTo(new Vector());

    harness.clock.advance(FROZEN);
    control.tick();
    assertThawed(zombie);
    assertThat(control.controlOf(zombie)).isEmpty();
  }

  @Test
  void aFrozenMobTakesAndDealsNoDamageButTheVoidStillReachesIt() {
    var zombie = zombie(-6);
    control.freeze(caster, zombie, FROZEN);
    var health = zombie.getHealth();

    var hit = ((LivingEntityMock) zombie).simulateDamage(4, (Entity) caster);
    var bite =
        caster.simulateDamage(
            3,
            DamageSource.builder(DamageType.MOB_ATTACK)
                .withCausingEntity(zombie)
                .withDirectEntity(zombie)
                .build());

    assertThat(hit.isCancelled()).isTrue();
    assertThat(zombie.getHealth()).isEqualTo(health);
    assertThat(bite.isCancelled()).isTrue();
    assertThat(control.controlOf(zombie)).as("a hit does not thaw it").contains(ControlKind.FROZEN);

    // MockBukkit cannot raise void damage; the rule every spell shield follows lets it through.
    assertThat(Unblockable.bypasses(EntityDamageEvent.DamageCause.VOID)).isTrue();
    assertThat(Unblockable.bypasses(EntityDamageEvent.DamageCause.KILL)).isTrue();
    assertThat(Unblockable.bypasses(EntityDamageEvent.DamageCause.ENTITY_ATTACK)).isFalse();
  }

  @Test
  void aFrozenMobThawsWhenItsChunkUnloadsItsCasterLeavesOrThePluginStops() {
    var unloaded = zombie(-6);
    var left = zombie(-7);
    var stopped = zombie(-8);
    var other = harness.server.addPlayer("Other");
    control.freeze(caster, unloaded, FROZEN);
    control.freeze(caster, left, FROZEN);
    control.freeze(other, stopped, FROZEN);

    var plugins = harness.server.getPluginManager();
    plugins.callEvent(
        new EntitiesUnloadEvent(unloaded.getLocation().getChunk(), List.<Entity>of(unloaded)));
    assertThawed(unloaded);

    plugins.callEvent(
        new PlayerQuitEvent(caster, Component.empty(), PlayerQuitEvent.QuitReason.DISCONNECTED));
    assertThawed(left);
    assertThat(stopped.hasGravity()).isFalse();

    control.releaseAll();
    assertThawed(stopped);
  }

  @Test
  void aMobACrashSavedFrozenThawsWhenItLoads() {
    var zombie = zombie(-6);
    control.freeze(caster, zombie, FROZEN);
    // The server died with the mob frozen; the next run has no record of it.
    var restarted = newControl();

    harness
        .server
        .getPluginManager()
        .callEvent(new EntitiesLoadEvent(zombie.getLocation().getChunk(), List.<Entity>of(zombie)));

    assertThawed(zombie);
    assertThat(restarted.controlOf(zombie)).isEmpty();
  }

  @Test
  void aMobThatFloatedBeforeItWasFrozenStillFloatsAfter() {
    var zombie = zombie(-6);
    zombie.setGravity(false);

    control.freeze(caster, zombie, FROZEN);
    control.releaseAll();

    assertThat(zombie.hasGravity()).isFalse();
    assertThat(zombie.isAware()).isTrue();
  }

  @Test
  void refreezingKeepsTheGravityItHadFirst() {
    var zombie = zombie(-6);

    control.freeze(caster, zombie, FROZEN);
    control.freeze(caster, zombie, FROZEN.multipliedBy(2));
    harness.clock.advance(FROZEN);
    control.tick();
    assertThat(zombie.hasGravity()).as("still frozen").isFalse();

    harness.clock.advance(FROZEN);
    control.tick();
    assertThawed(zombie);
  }
}
