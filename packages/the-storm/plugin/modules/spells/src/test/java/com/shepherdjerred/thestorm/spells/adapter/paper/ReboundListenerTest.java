package com.shepherdjerred.thestorm.spells.adapter.paper;

import static org.assertj.core.api.Assertions.assertThat;

import com.shepherdjerred.thestorm.core.world.SealedWorlds;
import com.shepherdjerred.thestorm.spells.domain.lasting.Buffs;
import java.time.Duration;
import java.util.List;
import java.util.Optional;
import java.util.Set;
import org.bukkit.Location;
import org.bukkit.damage.DamageSource;
import org.bukkit.damage.DamageType;
import org.bukkit.entity.Arrow;
import org.bukkit.entity.Entity;
import org.bukkit.entity.LivingEntity;
import org.bukkit.entity.Player;
import org.bukkit.event.entity.EntityDamageEvent;
import org.bukkit.event.entity.ProjectileHitEvent;
import org.bukkit.util.Vector;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockbukkit.mockbukkit.entity.LivingEntityMock;
import org.mockbukkit.mockbukkit.entity.PlayerMock;

/**
 * Overcharge, Soul Link and Repel through MockBukkit's damage and projectile events. The test
 * server deals magic damage through the event bus as a melee-looking hit, so these tests also prove
 * that an arc or a passed share never sets off another.
 */
final class ReboundListenerTest {

  private final Harness harness = new Harness();
  private final SpellState state = new SpellState();
  private final Guard guard = new Guard(harness.protection);
  private int magicHits;
  private final Harm harm = new Harm(guard, state, harness.clock, Optional.of(this::serverDamage));
  private final Lasting.Parts parts =
      new Lasting.Parts(
          harness.server,
          harness.clock,
          new Targets(Set.of()),
          guard,
          harm,
          SpellsPaper.fx(harness.config),
          state,
          new SealedWorlds());
  private PlayerMock alice;
  private PlayerMock bob;

  @BeforeEach
  void setUp() {
    var plugins = harness.server.getPluginManager();
    plugins.registerEvents(new BuffListener(parts), harness.plugin);
    plugins.registerEvents(new DeflectListener(parts), harness.plugin);
    plugins.registerEvents(harm, harness.plugin);
    alice = harness.server.addPlayer();
    bob = harness.server.addPlayer();
    alice.teleport(new Location(harness.world, -20.5, 64, 0.5));
    bob.teleport(new Location(harness.world, -18.5, 64, 0.5));
  }

  @AfterEach
  void tearDown() {
    harness.close();
  }

  private boolean serverDamage(LivingEntity target, double amount, Player source) {
    magicHits++;
    return !hit(source, target, amount).isCancelled();
  }

  private static EntityDamageEvent hit(Entity attacker, LivingEntity victim, double amount) {
    var type = attacker instanceof Player ? DamageType.PLAYER_ATTACK : DamageType.MOB_ATTACK;
    var source =
        DamageSource.builder(type).withCausingEntity(attacker).withDirectEntity(attacker).build();
    return ((LivingEntityMock) victim).simulateDamage(amount, source);
  }

  private void grant(Player holder, String spell, Buffs.Hook hook) {
    state
        .buffs()
        .grant(
            new Buffs.Buff(
                holder.getUniqueId(),
                holder.getUniqueId(),
                spell,
                List.of(hook),
                harness.clock.instant().plus(Duration.ofSeconds(15))));
  }

  private SightWorld.SeeingZombie zombie(double x) {
    var zombie = new SightWorld.SeeingZombie(harness.server);
    zombie.setLocation(new Location(harness.world, x, 64, 0.5));
    harness.server.registerEntity(zombie);
    return zombie;
  }

  @Test
  void anOverchargedSwingArcsToMoreMonstersOnceAndOnlyOnce() {
    grant(alice, "overcharge", new Buffs.Hook.Overcharge(2, 4, 6));
    var first = zombie(-22.5);
    var second = zombie(-25.5);
    var third = zombie(-28.5);
    var beyond = zombie(-31.5);

    hit(alice, first, 5);

    assertThat(first.getHealth()).isEqualTo(15);
    assertThat(second.getHealth()).isEqualTo(16);
    assertThat(third.getHealth()).isEqualTo(16);
    assertThat(beyond.getHealth()).isEqualTo(20);
    assertThat(magicHits).isEqualTo(2);

    hit(alice, first, 5);

    assertThat(magicHits).isEqualTo(2);
    assertThat(second.getHealth()).isEqualTo(16);
  }

  @Test
  void anArcNeverReachesAPlayer() {
    grant(alice, "overcharge", new Buffs.Hook.Overcharge(3, 4, 6));
    var first = zombie(-22.5);

    hit(alice, first, 5);

    assertThat(bob.getHealth()).isEqualTo(20);
    assertThat(magicHits).isZero();
  }

  @Test
  void aLinkPassesHalfTheHitWithoutBouncingBack() {
    grant(alice, "soullink", new Buffs.Hook.Share(bob.getUniqueId(), 0.5));
    grant(bob, "soullink", new Buffs.Hook.Share(alice.getUniqueId(), 0.5));
    var zombie = zombie(-22.5);

    hit(zombie, alice, 8);

    assertThat(alice.getHealth()).isEqualTo(16);
    assertThat(bob.getHealth()).isEqualTo(16);
    assertThat(magicHits).isEqualTo(1);
  }

  @Test
  void aLinkIntoAPvpOffClaimPassesNothing() {
    bob.teleport(new Location(harness.world, 5.5, 64, 0.5));
    grant(alice, "soullink", new Buffs.Hook.Share(bob.getUniqueId(), 0.5));

    hit(zombie(-22.5), alice, 8);

    assertThat(bob.getHealth()).isEqualTo(20);
  }

  @Test
  void anArrowGlancesOffARepelledPlayer() {
    grant(alice, "repel", new Buffs.Hook.Deflect());
    var arrow = harness.world.spawn(new Location(harness.world, -19.8, 65, 0.5), Arrow.class);
    arrow.setVelocity(new Vector(-2, 0, 0));
    arrow.setShooter(bob);

    var event = new ProjectileHitEvent(arrow, alice, null, null);
    harness.server.getPluginManager().callEvent(event);

    assertThat(event.isCancelled()).isTrue();
    assertThat(arrow.getVelocity().getX()).isPositive();
    assertThat(arrow.getShooter()).isEqualTo(bob);
  }

  @Test
  void anArrowHitsSomeoneWithoutRepel() {
    var arrow = harness.world.spawn(new Location(harness.world, -17.8, 65, 0.5), Arrow.class);
    arrow.setVelocity(new Vector(-2, 0, 0));

    var event = new ProjectileHitEvent(arrow, bob, null, null);
    harness.server.getPluginManager().callEvent(event);

    assertThat(event.isCancelled()).isFalse();
  }
}
