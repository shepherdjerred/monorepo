package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.spells.domain.SpellKind;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import org.bukkit.Location;
import org.bukkit.Material;
import org.bukkit.block.BlockFace;
import org.bukkit.entity.Cow;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.entity.Projectile;
import org.bukkit.entity.Snowball;
import org.bukkit.event.entity.ProjectileHitEvent;
import org.bukkit.event.world.EntitiesUnloadEvent;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/** Spell projectiles hit as their caster, through the protection check, and change no block. */
final class SpellProjectilesTest {

  private static final double DAMAGE = 2;

  /** One blow the server dealt: who, how much, credited to whom. */
  private record Hurt(LivingEntity target, double amount, Player caster) {}

  private final Harness harness = new Harness();
  private final List<Hurt> hurts = new ArrayList<>();
  private final SpellProjectiles projectiles = projectiles();
  private final PlayerMock caster = harness.server.addPlayer("Caster");

  @AfterEach
  void tearDown() {
    harness.close();
  }

  private SpellProjectiles projectiles() {
    var guard = new Guard(harness.protection);
    var harm =
        new Harm(
            guard,
            new SpellState(),
            harness.clock,
            Optional.of((target, amount, source) -> {
              hurts.add(new Hurt(target, amount, source));
              target.setHealth(Math.max(0, target.getHealth() - amount));
              return true;
            }));
    var created =
        new SpellProjectiles(
            harm,
            new Targets(SpellsPaper.immune(harness.config)),
            SpellsPaper.fx(harness.config),
            new ServerClock(harness.server, harness.clock));
    harness.server.getPluginManager().registerEvents(created, harness.plugin);
    return created;
  }

  private Projectile throwAt(double x) {
    caster.teleport(new Location(harness.world, x, 64, 0, -90, 0));
    return projectiles.launch(
        caster,
        new SpellProjectiles.Shot(
            SpellKind.PEBBLE,
            Snowball.class,
            Optional.of(Material.COBBLESTONE),
            1.5,
            Duration.ofSeconds(4),
            (target, heading) -> Harm.Blow.none().withDamage(DAMAGE),
            SpellProjectiles.Wake.none()));
  }

  private Cow cow(double x) {
    return harness.world.spawn(new Location(harness.world, x, 64, 0), Cow.class);
  }

  private ProjectileHitEvent hit(Projectile projectile, Entity target) {
    var event = new ProjectileHitEvent(projectile, target, null, null);
    harness.server.getPluginManager().callEvent(event);
    return event;
  }

  @Test
  void aSpellProjectileBelongsToItsCasterAndIsNeverSaved() {
    var projectile = throwAt(-10);

    assertThat(projectile.getShooter()).isEqualTo(caster);
    assertThat(projectile.isPersistent()).isFalse();
    assertThat(projectiles.flying(projectile)).isTrue();
  }

  @Test
  void aHitLandsTheSpellsBlowCreditedToTheCasterOnce() {
    var cow = cow(-6);
    var projectile = throwAt(-10);

    var event = hit(projectile, cow);
    hit(projectile, cow);

    assertThat(event.isCancelled()).as("the vanilla hit never happens").isTrue();
    assertThat(hurts).containsExactly(new Hurt(cow, DAMAGE, caster));
    assertThat(projectile.isValid()).isFalse();
    assertThat(projectiles.flying(projectile)).isFalse();
  }

  @Test
  void aCreatureOnProtectedLandIsUntouched() {
    var cow = cow(6);
    var health = cow.getHealth();
    var projectile = throwAt(2);

    var event = hit(projectile, cow);

    assertThat(event.isCancelled()).isTrue();
    assertThat(hurts).isEmpty();
    assertThat(cow.getHealth()).isEqualTo(health);
  }

  @Test
  void aHitOnABlockChangesNothing() {
    var block = harness.world.getBlockAt(-5, 64, 0);
    block.setType(Material.GLASS);
    var projectile = throwAt(-10);

    var event = new ProjectileHitEvent(projectile, null, block, BlockFace.WEST);
    harness.server.getPluginManager().callEvent(event);

    assertThat(event.isCancelled()).isTrue();
    assertThat(block.getType()).isEqualTo(Material.GLASS);
    assertThat(harness.recordedChanges).isEmpty();
    assertThat(hurts).isEmpty();
  }

  @Test
  void theCasterCannotBeHitByTheirOwnSpell() {
    var projectile = throwAt(-10);

    hit(projectile, caster);

    assertThat(hurts).isEmpty();
  }

  @Test
  void aProjectileOfAnOfflineCasterFizzles() {
    var cow = cow(-6);
    var projectile = throwAt(-10);
    caster.disconnect();

    hit(projectile, cow);

    assertThat(hurts).isEmpty();
  }

  @Test
  void projectilesVanishWhenTheirTimeRunsOutTheirChunkUnloadsOrThePluginStops() {
    var expiring = throwAt(-10);
    harness.clock.advance(Duration.ofSeconds(4));
    projectiles.tick();
    assertThat(expiring.isValid()).isFalse();
    assertThat(projectiles.flying(expiring)).isFalse();

    var unloaded = throwAt(-10);
    harness
        .server
        .getPluginManager()
        .callEvent(
            new EntitiesUnloadEvent(unloaded.getLocation().getChunk(), List.<Entity>of(unloaded)));
    assertThat(projectiles.flying(unloaded)).isFalse();
    assertThat(unloaded.isValid()).isFalse();

    var stopped = throwAt(-10);
    projectiles.clear();
    assertThat(stopped.isValid()).isFalse();
    assertThat(projectiles.flying(stopped)).isFalse();
  }
}
